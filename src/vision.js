import { FilesetResolver, GestureRecognizer } from '@mediapipe/tasks-vision'
import { SelfieSegmentation } from '@mediapipe/selfie_segmentation'
import { assetUrl, getAppBaseUrl } from './assetUrl'

function dist(a, b) {
  const dx = a.x - b.x
  const dy = a.y - b.y
  return Math.hypot(dx, dy)
}

function isHandMakingV(landmarks) {
  if (!landmarks || landmarks.length < 21) return false
  const wrist = landmarks[0]
  const indexMcp = landmarks[5]
  const indexPip = landmarks[6]
  const indexTip = landmarks[8]
  const middleMcp = landmarks[9]
  const middlePip = landmarks[10]
  const middleTip = landmarks[12]
  const ringPip = landmarks[14]
  const ringTip = landmarks[16]
  const pinkyPip = landmarks[18]
  const pinkyTip = landmarks[20]

  const indexExtended = dist(indexTip, wrist) > dist(indexPip, wrist) * 1.16
  const middleExtended = dist(middleTip, wrist) > dist(middlePip, wrist) * 1.16
  const ringCurled = dist(ringTip, wrist) < dist(ringPip, wrist) * 1.06
  const pinkyCurled = dist(pinkyTip, wrist) < dist(pinkyPip, wrist) * 1.06
  const vSpread = dist(indexTip, middleTip) > dist(indexMcp, middleMcp) * 1.18

  return indexExtended && middleExtended && ringCurled && pinkyCurled && vSpread
}

function trimTransparentCanvas(sourceCanvas, padding = 12) {
  const w = sourceCanvas.width
  const h = sourceCanvas.height
  const ctx = sourceCanvas.getContext('2d')
  const { data } = ctx.getImageData(0, 0, w, h)

  let minX = w
  let minY = h
  let maxX = -1
  let maxY = -1

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 28) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }

  if (maxX < minX || maxY < minY) return sourceCanvas

  const cropX = Math.max(0, minX - padding)
  const cropY = Math.max(0, minY - padding)
  const cropW = Math.min(w - cropX, maxX - minX + padding * 2)
  const cropH = Math.min(h - cropY, maxY - minY + padding + 4)

  const trimmed = document.createElement('canvas')
  trimmed.width = Math.max(1, cropW)
  trimmed.height = Math.max(1, cropH)
  trimmed
    .getContext('2d')
    .drawImage(sourceCanvas, cropX, cropY, cropW, cropH, 0, 0, trimmed.width, trimmed.height)
  return trimmed
}

function canvasToFastBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      blob => {
        if (blob) resolve(blob)
        else reject(new Error('No se pudo codificar el recorte.'))
      },
      'image/webp',
      0.92
    )
  })
}

export async function createLocalVisionEngine(onProgressStatus) {
  let lastVideoTimestamp = 0
  let pendingMediaPipe = null
  let nextJobId = 1
  const pendingWorkerJobs = new Map()

  onProgressStatus?.('Cargando detector de mano en "V"…')
  const vision = await FilesetResolver.forVisionTasks(
    assetUrl('mediapipe/wasm').replace(/\/$/, '')
  )
  const gestureRecognizer = await GestureRecognizer.createFromOptions(vision, {
    baseOptions: { modelAssetPath: assetUrl('models/gesture_recognizer.task') },
    runningMode: 'VIDEO',
    numHands: 2
  })

  // Respaldo rápido MediaPipe
  const selfieSegmenter = new SelfieSegmentation({
    locateFile: file => assetUrl(`segmentation/${file}`)
  })
  selfieSegmenter.setOptions({ modelSelection: 1 })
  selfieSegmenter.onResults(results => {
    if (pendingMediaPipe) {
      const resolver = pendingMediaPipe
      pendingMediaPipe = null
      resolver.resolve(results)
    }
  })

  // Iniciar Web Worker dedicado (WebGPU FP16 en segundo plano sin bloquear jamás la UI)
  let worker = null
  let rmbgReady = false
  let backendName = 'wasm'

  try {
    worker = new Worker(new URL('./cutout.worker.js', import.meta.url), { type: 'module' })
    const workerBootPromise = new Promise((resolve, reject) => {
      const bootTimeout = setTimeout(() => reject(new Error('Tiempo agotado iniciando worker IA')), 25000)
      worker.onmessage = event => {
        const msg = event.data
        if (msg?.type === 'status') {
          onProgressStatus?.(msg.message)
          return
        }
        if (msg?.type === 'ready') {
          clearTimeout(bootTimeout)
          backendName = msg.backend || 'webgpu-fp16'
          resolve(true)
          return
        }
        if (msg?.type === 'cutout-done') {
          const job = pendingWorkerJobs.get(msg.id)
          if (job) {
            pendingWorkerJobs.delete(msg.id)
            job.resolve(msg.blob)
          }
          return
        }
        if (msg?.type === 'error') {
          clearTimeout(bootTimeout)
          if (msg.id && pendingWorkerJobs.has(msg.id)) {
            const job = pendingWorkerJobs.get(msg.id)
            pendingWorkerJobs.delete(msg.id)
            job.reject(new Error(msg.error))
          } else {
            reject(new Error(msg.error || 'Error en worker de recorte'))
          }
        }
      }
      worker.onerror = err => {
        clearTimeout(bootTimeout)
        reject(err)
      }
    })

    worker.postMessage({ type: 'init', baseUrl: getAppBaseUrl() })
    rmbgReady = await workerBootPromise
  } catch (err) {
    console.warn('Worker RMBG no disponible, usando MediaPipe de respaldo:', err)
    worker?.terminate?.()
    worker = null
    rmbgReady = false
  }

  function detectVictory(videoEl, timestampMs) {
    if (!videoEl || videoEl.readyState < 2) return { detected: false }
    let ts = Math.round(timestampMs)
    if (ts <= lastVideoTimestamp) ts = lastVideoTimestamp + 1
    lastVideoTimestamp = ts

    const res = gestureRecognizer.recognizeForVideo(videoEl, ts)
    const gestures = res.gestures || []
    const hands = res.landmarks || []

    for (let i = 0; i < Math.max(gestures.length, hands.length); i++) {
      const topCategory = gestures[i]?.[0]
      const byClassifier =
        topCategory?.categoryName === 'Victory' && (topCategory?.score ?? 0) >= 0.46
      const byGeometry = isHandMakingV(hands[i])
      if (byClassifier || byGeometry) {
        return { detected: true, score: topCategory?.score ?? 0.85 }
      }
    }
    return { detected: false }
  }

  // Reutilizar un único canvas de captura para no alojar memoria extra por foto
  const snapCanvas = document.createElement('canvas')
  const snapCtx = snapCanvas.getContext('2d')

  function grabVideoSnapshot(videoEl, { mirrorOutput = false } = {}) {
    const srcW = videoEl.videoWidth
    const srcH = videoEl.videoHeight
    if (!srcW || !srcH) throw new Error('La cámara aún no tiene imagen lista.')

    // 960px da excelente definición en el escenario (donde miden ~385px) y acelera la transferencia
    const maxWidth = 960
    const scale = Math.min(1, maxWidth / srcW)
    const w = Math.round(srcW * scale)
    const h = Math.round(srcH * scale)

    if (snapCanvas.width !== w || snapCanvas.height !== h) {
      snapCanvas.width = w
      snapCanvas.height = h
    }

    snapCtx.clearRect(0, 0, w, h)
    if (mirrorOutput) {
      snapCtx.save()
      snapCtx.translate(w, 0)
      snapCtx.scale(-1, 1)
      snapCtx.drawImage(videoEl, 0, 0, w, h)
      snapCtx.restore()
    } else {
      snapCtx.drawImage(videoEl, 0, 0, w, h)
    }

    return snapCanvas
  }

  /**
   * Lanza el recorte INMEDIATAMENTE en segundo plano apenas se toma cada foto,
   * de modo que las Fotos 1 y 2 ya están recortadas antes de que suene la Foto 3.
   */
  async function startCutoutJob(videoEl, { mode = 'rmbg', threshold = 0.48, mirrorOutput = false } = {}) {
    const frameCanvas = grabVideoSnapshot(videoEl, { mirrorOutput })

    if (mode === 'rmbg' && rmbgReady && worker) {
      const bitmap = await createImageBitmap(frameCanvas)
      const id = nextJobId++
      return new Promise((resolve, reject) => {
        pendingWorkerJobs.set(id, { resolve, reject })
        worker.postMessage({ type: 'cutout', id, bitmap, threshold }, [bitmap])
      })
    }

    // Respaldo rápido MediaPipe (clonamos el snapshot porque snapCanvas es reutilizable)
    const clone = document.createElement('canvas')
    clone.width = frameCanvas.width
    clone.height = frameCanvas.height
    clone.getContext('2d').drawImage(frameCanvas, 0, 0)
    return processMediaPipeFallback(clone, threshold)
  }

  async function processMediaPipeFallback(snapshot, threshold) {
    const w = snapshot.width
    const h = snapshot.height
    const results = await new Promise((resolve, reject) => {
      pendingMediaPipe = { resolve, reject }
      selfieSegmenter.send({ image: snapshot }).catch(err => {
        pendingMediaPipe = null
        reject(err)
      })
    })

    const out = document.createElement('canvas')
    out.width = w
    out.height = h
    const outCtx = out.getContext('2d')
    outCtx.drawImage(results.segmentationMask, 0, 0, w, h)
    const mask = outCtx.getImageData(0, 0, w, h)
    for (let p = 3; p < mask.data.length; p += 4) {
      const confidence = mask.data[p] / 255
      const edge = Math.max(0, Math.min(1, (confidence - threshold) / 0.12))
      mask.data[p] = Math.round(edge * edge * (3 - 2 * edge) * 255)
    }
    outCtx.putImageData(mask, 0, 0)
    outCtx.globalCompositeOperation = 'source-in'
    outCtx.drawImage(snapshot, 0, 0, w, h)
    outCtx.globalCompositeOperation = 'source-over'

    return canvasToFastBlob(trimTransparentCanvas(out))
  }

  function destroy() {
    for (const job of pendingWorkerJobs.values()) {
      job.reject(new Error('Motor cerrado'))
    }
    pendingWorkerJobs.clear()
    worker?.terminate?.()
    worker = null
    gestureRecognizer?.close?.()
    selfieSegmenter?.close?.()
  }

  return {
    rmbgReady,
    backendName,
    detectVictory,
    startCutoutJob,
    captureCutout: startCutoutJob,
    destroy
  }
}
