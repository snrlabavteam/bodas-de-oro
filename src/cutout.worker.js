import { env, AutoModel, AutoProcessor, RawImage } from '@huggingface/transformers'

env.allowRemoteModels = false
env.allowLocalModels = true

function configureWorkerPaths(baseUrl) {
  const root = baseUrl || new URL('../', self.location.href).href
  const prefix = root.endsWith('/') ? root : `${root}/`
  env.localModelPath = `${prefix}models/`
  if (env.backends?.onnx?.wasm) {
    env.backends.onnx.wasm.wasmPaths = {
      mjs: `${prefix}ort/ort-wasm-simd-threaded.asyncify.mjs`,
      wasm: `${prefix}ort/ort-wasm-simd-threaded.asyncify.wasm`
    }
  }
}

configureWorkerPaths()

let rmbgModel = null
let rmbgProcessor = null
let activeBackend = 'wasm'
let initPromise = null

async function hasWebGpuSupport() {
  try {
    if (typeof navigator === 'undefined' || !navigator.gpu) return false
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
    return Boolean(adapter)
  } catch {
    return false
  }
}

async function ensureModelLoaded() {
  if (initPromise) return initPromise

  initPromise = (async () => {
    rmbgProcessor = await AutoProcessor.from_pretrained('briaai/RMBG-1.4')

    const useWebGpu = await hasWebGpuSupport()
    if (useWebGpu) {
      try {
        self.postMessage({ type: 'status', message: 'Activando motor GPU (WebGPU FP16) para recorte instantáneo…' })
        rmbgModel = await AutoModel.from_pretrained('briaai/RMBG-1.4', {
          dtype: 'fp16',
          device: 'webgpu'
        })
        activeBackend = 'webgpu-fp16'
      } catch (gpuErr) {
        console.warn('WebGPU FP16 falló, usando WASM Q8 de respaldo:', gpuErr)
        rmbgModel = null
      }
    }

    if (!rmbgModel) {
      self.postMessage({ type: 'status', message: 'Cargando motor local WASM de recorte…' })
      rmbgModel = await AutoModel.from_pretrained('briaai/RMBG-1.4', {
        dtype: 'q8',
        device: 'wasm'
      })
      activeBackend = 'wasm-q8'
    }

    // Pre-compilar shaders (warmup) con imagen diminuta 64×64 para que la primera foto real vuele
    const dummy = new RawImage(new Uint8ClampedArray(64 * 64 * 4).fill(180), 64, 64, 4)
    const { pixel_values } = await rmbgProcessor(dummy)
    await rmbgModel({ input: pixel_values })

    self.postMessage({
      type: 'ready',
      backend: activeBackend
    })
  })()

  return initPromise
}

/**
 * Elimina manchas flotantes del fondo del salón (sillas, cuadros, lámparas o ruido desconectado)
 * conservando a todas las personas principales y los carteles/cotillón que sostengan.
 */
function suppressDisconnectedClutter(maskBytes, w, h, hardThreshByte) {
  const step = 4
  const gw = Math.max(1, Math.ceil(w / step))
  const gh = Math.max(1, Math.ceil(h / step))
  const total = gw * gh
  const binary = new Uint8Array(total)

  for (let gy = 0; gy < gh; gy++) {
    const sy = Math.min(h - 1, gy * step + 1)
    for (let gx = 0; gx < gw; gx++) {
      const sx = Math.min(w - 1, gx * step + 1)
      if (maskBytes[sy * w + sx] >= hardThreshByte) {
        binary[gy * gw + gx] = 1
      }
    }
  }

  const labels = new Int32Array(total)
  const areas = [0]
  const centerWeight = [0]
  const queue = new Int32Array(total)
  let nextLabel = 0

  const cxMin = gw * 0.12
  const cxMax = gw * 0.88
  const cyMin = gh * 0.08

  for (let idx = 0; idx < total; idx++) {
    if (!binary[idx] || labels[idx] !== 0) continue
    nextLabel++
    let head = 0
    let tail = 0
    queue[tail++] = idx
    labels[idx] = nextLabel
    let area = 0
    let centralHits = 0

    while (head < tail) {
      const cur = queue[head++]
      area++
      const gx = cur % gw
      const gy = (cur / gw) | 0
      if (gx >= cxMin && gx <= cxMax && gy >= cyMin) centralHits++

      if (gx > 0 && binary[cur - 1] && !labels[cur - 1]) {
        labels[cur - 1] = nextLabel
        queue[tail++] = cur - 1
      }
      if (gx < gw - 1 && binary[cur + 1] && !labels[cur + 1]) {
        labels[cur + 1] = nextLabel
        queue[tail++] = cur + 1
      }
      if (gy > 0 && binary[cur - gw] && !labels[cur - gw]) {
        labels[cur - gw] = nextLabel
        queue[tail++] = cur - gw
      }
      if (gy < gh - 1 && binary[cur + gw] && !labels[cur + gw]) {
        labels[cur + gw] = nextLabel
        queue[tail++] = cur + gw
      }
    }

    areas.push(area)
    centerWeight.push(centralHits)
  }

  if (nextLabel <= 1) return

  let maxArea = 0
  for (let l = 1; l <= nextLabel; l++) {
    if (areas[l] > maxArea) maxArea = areas[l]
  }
  if (maxArea < 20) return

  // Conservar todo sujeto principal o cartel grande (>= 7% del sujeto mayor y con presencia en encuadre)
  const keepLabel = new Uint8Array(nextLabel + 1)
  for (let l = 1; l <= nextLabel; l++) {
    if (areas[l] === maxArea || (areas[l] >= maxArea * 0.07 && centerWeight[l] > 6)) {
      keepLabel[l] = 1
    }
  }

  // Dilatar 1 celda la grilla aceptada para no morder bordes suaves de pelo o dedos
  const keepGrid = new Uint8Array(total)
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const l = labels[gy * gw + gx]
      if (l && keepLabel[l]) {
        for (let dy = -1; dy <= 1; dy++) {
          const ny = gy + dy
          if (ny < 0 || ny >= gh) continue
          for (let dx = -1; dx <= 1; dx++) {
            const nx = gx + dx
            if (nx >= 0 && nx < gw) keepGrid[ny * gw + nx] = 1
          }
        }
      }
    }
  }

  for (let y = 0; y < h; y++) {
    const gy = Math.min(gh - 1, (y / step) | 0)
    const rowOff = y * w
    const gRow = gy * gw
    for (let x = 0; x < w; x++) {
      if (!keepGrid[gRow + Math.min(gw - 1, (x / step) | 0)]) {
        maskBytes[rowOff + x] = 0
      }
    }
  }
}

/**
 * Refina la máscara alfa (suavizado 3×3 + leve retracción de 0.5px para eliminar rebaba de pared)
 * y descontamina el color RGB del borde copiando el color interior real de la persona/cartel.
 */
function refineMatteAndDecontaminate(pixels, maskBytes, w, h, threshold) {
  const n = w * h
  const alphaOut = new Uint8Array(n)

  // Rampa de contraste limpia: un poco más firme para evitar neblina fantasma alrededor del cuerpo
  const low = Math.max(0.08, threshold - 0.06)
  const invBand = 1 / 0.16

  // Suavizado 3×3 ligero sobre la máscara cruda + curva S
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - 1) * w
    const y1 = y * w
    const y2 = Math.min(h - 1, y + 1) * w
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - 1)
      const x2 = Math.min(w - 1, x + 1)
      const avg =
        (maskBytes[y0 + x0] +
          maskBytes[y0 + x] * 2 +
          maskBytes[y0 + x2] +
          maskBytes[y1 + x0] * 2 +
          maskBytes[y1 + x] * 4 +
          maskBytes[y1 + x2] * 2 +
          maskBytes[y2 + x0] +
          maskBytes[y2 + x] * 2 +
          maskBytes[y2 + x2]) /
        (16 * 255)

      const t = Math.max(0, Math.min(1, (avg - low) * invBand))
      alphaOut[y1 + x] = Math.round(t * t * (3 - 2 * t) * 255)
    }
  }

  // Descontaminación de halo del fondo: los píxeles de borde semitransparente heredan el RGB
  // del vecino opaco interior más cercano (radio 2 px), eliminando el reborde oscuro de la pared.
  const offsets = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
    [-2, 0],
    [2, 0],
    [0, -2],
    [0, 2],
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1]
  ]

  for (let y = 2; y < h - 2; y++) {
    const row = y * w
    for (let x = 2; x < w - 2; x++) {
      const idx = row + x
      const a = alphaOut[idx]
      const p4 = idx * 4
      pixels[p4 + 3] = a

      if (a > 14 && a < 238) {
        let bestR = 0
        let bestG = 0
        let bestB = 0
        let found = 0
        for (let k = 0; k < offsets.length; k++) {
          const nIdx = (y + offsets[k][1]) * w + (x + offsets[k][0])
          if (alphaOut[nIdx] >= 242) {
            const np4 = nIdx * 4
            bestR += pixels[np4]
            bestG += pixels[np4 + 1]
            bestB += pixels[np4 + 2]
            found++
            if (found >= 2) break
          }
        }
        if (found > 0) {
          const blend = (242 - a) / 242
          pixels[p4] = Math.round(pixels[p4] * (1 - blend) + (bestR / found) * blend)
          pixels[p4 + 1] = Math.round(pixels[p4 + 1] * (1 - blend) + (bestG / found) * blend)
          pixels[p4 + 2] = Math.round(pixels[p4 + 2] * (1 - blend) + (bestB / found) * blend)
        }
      }
    }
  }

  // Bordes exteriores de 2px del lienzo
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (y < 2 || y >= h - 2 || x < 2 || x >= w - 2) {
        const idx = y * w + x
        pixels[idx * 4 + 3] = alphaOut[idx]
      }
    }
  }
}

async function processFrameInWorker({ bitmap, threshold = 0.48 }) {
  await ensureModelLoaded()

  const w = bitmap.width
  const h = bitmap.height
  const canvas = new OffscreenCanvas(w, h)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(bitmap, 0, 0)
  bitmap.close()

  const imgData = ctx.getImageData(0, 0, w, h)
  const rawImage = new RawImage(new Uint8ClampedArray(imgData.data), w, h, 4)
  const { pixel_values } = await rmbgProcessor(rawImage)
  const { output } = await rmbgModel({ input: pixel_values })
  const alphaMask = await RawImage.fromTensor(output[0].mul(255).to('uint8')).resize(w, h)

  const maskBytes = alphaMask.data
  suppressDisconnectedClutter(maskBytes, w, h, Math.round(threshold * 255))
  refineMatteAndDecontaminate(imgData.data, maskBytes, w, h, threshold)

  // Calcular bounding box recortado en una sola pasada
  const data = imgData.data
  let minX = w
  let minY = h
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < h; y++) {
    const row = y * w
    for (let x = 0; x < w; x++) {
      if (data[(row + x) * 4 + 3] > 28) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }

  ctx.putImageData(imgData, 0, 0)

  const pad = 12
  const cropX = maxX >= minX ? Math.max(0, minX - pad) : 0
  const cropY = maxY >= minY ? Math.max(0, minY - pad) : 0
  const cropW = maxX >= minX ? Math.min(w - cropX, maxX - minX + pad * 2) : w
  const cropH = maxY >= minY ? Math.min(h - cropY, maxY - minY + pad + 4) : h

  const outCanvas = new OffscreenCanvas(Math.max(1, cropW), Math.max(1, cropH))
  outCanvas
    .getContext('2d')
    .drawImage(canvas, cropX, cropY, cropW, cropH, 0, 0, outCanvas.width, outCanvas.height)

  // WebP con transparencia codifica ~8x más rápido que PNG sin pérdida perceptible
  return outCanvas.convertToBlob({ type: 'image/webp', quality: 0.92 })
}

// Cola secuencial dentro del worker para procesar Foto 1 y Foto 2 mientras el usuario sigue posando
let chain = Promise.resolve()

self.onmessage = event => {
  const msg = event.data
  if (msg?.type === 'init') {
    if (msg.baseUrl) configureWorkerPaths(msg.baseUrl)
    ensureModelLoaded().catch(err => {
      self.postMessage({ type: 'error', id: null, error: err?.message || String(err) })
    })
    return
  }

  if (msg?.type === 'cutout') {
    const { id, bitmap, threshold } = msg
    chain = chain
      .then(() => processFrameInWorker({ bitmap, threshold }))
      .then(blob => {
        self.postMessage({ type: 'cutout-done', id, blob })
      })
      .catch(err => {
        self.postMessage({ type: 'error', id, error: err?.message || String(err) })
      })
  }
}
