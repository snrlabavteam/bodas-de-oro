import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { Application, Container, Graphics, Sprite, Texture } from 'pixi.js'
import { assetUrl } from './assetUrl'

const STAGE_W = 1280
const STAGE_H = 720

const PAPER_CONFETTI_COLORS = [
  0xd95348, // coral corazón de papel
  0xe4b248, // oro envejecido
  0xf6ebd2, // papel crema
  0x4f9296, // turquesa mar pintado
  0x5b845e  // verde botánico
]

function loadRawImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = async () => {
      try {
        if (img.decode) await img.decode()
        resolve(img)
      } catch (e) {
        reject(e)
      }
    }
    img.onerror = () => reject(new Error(`No se pudo cargar imagen: ${url}`))
    img.src = url
  })
}

async function loadImageTexture(url) {
  const img = await loadRawImage(url)
  return Texture.from(img)
}

/**
 * Convierte de forma ultrarrápida (~4 ms) el recorte de cada invitado en una figurita de papel
 * artesanal con borde crema (#f5ead0), sombra de cartulina y tono cálido coherente con el diorama.
 */
async function loadCollageCutoutTexture(url) {
  let source = null
  let shouldClose = false
  try {
    const resp = await fetch(url)
    const blob = await resp.blob()
    source = await createImageBitmap(blob)
    shouldClose = true
  } catch {
    source = await loadRawImage(url)
  }

  const maxDim = 420
  const scale = Math.min(1, maxDim / Math.max(source.width || 1, source.height || 1))
  const w = Math.max(1, Math.round(source.width * scale))
  const h = Math.max(1, Math.round(source.height * scale))
  const pad = 14
  const cw = w + pad * 2
  const ch = h + pad * 2

  const sil = document.createElement('canvas')
  sil.width = w
  sil.height = h
  const sCtx = sil.getContext('2d')
  sCtx.drawImage(source, 0, 0, w, h)
  sCtx.globalCompositeOperation = 'source-in'
  sCtx.fillStyle = '#f5ead0'
  sCtx.fillRect(0, 0, w, h)

  // Armar primero la silueta de cartulina crema con 8 toques rápidos
  const paper = document.createElement('canvas')
  paper.width = cw
  paper.height = ch
  const pCtx = paper.getContext('2d')
  const taps = 8
  const borderRadius = 5.5
  for (let i = 0; i < taps; i++) {
    const a = (i / taps) * Math.PI * 2
    const r = borderRadius + (i % 2 === 0 ? 0.9 : -0.4)
    pCtx.drawImage(sil, pad + Math.cos(a) * r, pad + Math.sin(a) * r)
  }

  const out = document.createElement('canvas')
  out.width = cw
  out.height = ch
  const ctx = out.getContext('2d')

  // Sombra de cartulina en una sola pasada acelerada por hardware
  ctx.save()
  ctx.shadowColor = 'rgba(48, 24, 16, 0.46)'
  ctx.shadowBlur = 4
  ctx.shadowOffsetX = 3
  ctx.shadowOffsetY = 4
  ctx.drawImage(paper, 0, 0)
  ctx.restore()

  ctx.save()
  ctx.filter = 'sepia(0.11) saturate(1.02) contrast(1.03)'
  ctx.drawImage(source, pad, pad, w, h)
  ctx.restore()

  if (shouldClose) source.close?.()
  return Texture.from(out)
}

/**
 * Parche de papel crema envejecido para superponer sobre la banderola del biplano
 * únicamente si el operador cambia el texto por defecto «50 años de lealtad».
 */
function buildCustomBannerOverlayTexture(customText) {
  const w = 318
  const h = 76
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')

  const grad = ctx.createLinearGradient(0, 0, w, h)
  grad.addColorStop(0, '#efe3c6')
  grad.addColorStop(0.5, '#f3e8ce')
  grad.addColorStop(1, '#e6d5b2')
  ctx.fillStyle = grad
  ctx.beginPath()
  ctx.moveTo(4, 8)
  ctx.quadraticCurveTo(w * 0.5, 22, w - 4, 14)
  ctx.lineTo(w - 4, h - 6)
  ctx.quadraticCurveTo(w * 0.5, h + 4, 4, h - 14)
  ctx.closePath()
  ctx.fill()

  const clean = customText.trim()
  const fontSize = clean.length > 22 ? 19 : clean.length > 16 ? 23 : 27
  ctx.save()
  ctx.translate(w / 2, h * 0.54)
  ctx.rotate(0.035)
  ctx.fillStyle = '#9c732b'
  ctx.font = `italic 900 ${fontSize}px Georgia, "Times New Roman", serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(clean, 0, 0)
  ctx.restore()

  return Texture.from(c)
}

/**
 * Estampa texto editable con acabado de pan de oro antiguo y textura real de fibras de algodón
 * sobre la banderola fotográfica de papel artesanal (layer-balcony-banner.png, 460×83).
 */
function buildHandmadeBalconyBannerTexture(blankBannerImg, protagonistNames) {
  const label = (protagonistNames || '').trim()
  const w = blankBannerImg.width || 460
  const h = blankBannerImg.height || 83

  const c = document.createElement('canvas')
  c.width = w
  c.height = h + 10
  const ctx = c.getContext('2d')

  // 1. Sombra cálida de papel colgado sobre la mampostería del balcón
  ctx.save()
  ctx.shadowColor = 'rgba(46, 18, 12, 0.36)'
  ctx.shadowBlur = 6
  ctx.shadowOffsetX = 1
  ctx.shadowOffsetY = 4
  ctx.drawImage(blankBannerImg, 0, 2, w, h)
  ctx.restore()

  if (!label) {
    return Texture.from(c)
  }

  // 2. Capa separada para estampar las letras siguiendo la curva catenaria real del papel:
  //    y(x) = 52.5 - 12.25 * ((x - 230) / 145)^2
  const textCanvas = document.createElement('canvas')
  textCanvas.width = w
  textCanvas.height = h + 10
  const tCtx = textCanvas.getContext('2d')

  const maxSpan = 266 // Zona limpia entre los dos corazones rojos de papel
  let fontSize = label.length > 26 ? 17 : label.length > 20 ? 20 : label.length > 14 ? 23 : 26
  const setFont = sz => {
    tCtx.font = `italic 900 ${sz}px Georgia, "Times New Roman", serif`
  }
  setFont(fontSize)

  const chars = Array.from(label)
  const tracking = fontSize * 0.04
  const measureTotal = () =>
    chars.reduce((acc, ch) => acc + tCtx.measureText(ch).width, 0) +
    Math.max(0, chars.length - 1) * tracking

  let totalW = measureTotal()
  if (totalW > maxSpan) {
    fontSize = Math.max(13, fontSize * (maxSpan / totalW))
    setFont(fontSize)
    totalW = measureTotal()
  }

  const centerX = w / 2
  let cursorX = centerX - totalW / 2

  chars.forEach(ch => {
    const cw = tCtx.measureText(ch).width
    const charMidX = cursorX + cw / 2
    const dx = charMidX - centerX
    const u = dx / 145
    const cy = 52.2 - 12.25 * u * u
    const angle = -0.00116 * dx

    tCtx.save()
    tCtx.translate(charMidX, cy)
    tCtx.rotate(angle)
    tCtx.textAlign = 'center'
    tCtx.textBaseline = 'middle'

    // Sombra profunda de cuño / bajo relieve sobre papel
    tCtx.fillStyle = 'rgba(72, 41, 12, 0.52)'
    tCtx.fillText(ch, 0.7, 1.15)

    // Brillo superior de pan de oro
    tCtx.fillStyle = 'rgba(255, 244, 202, 0.62)'
    tCtx.fillText(ch, -0.55, -0.65)

    // Cuerpo de oro envejecido (mismo tono que «50 años de lealtad» en la avioneta)
    const g = tCtx.createLinearGradient(0, -fontSize * 0.5, 0, fontSize * 0.5)
    g.addColorStop(0, '#b68934')
    g.addColorStop(0.48, '#956a1e')
    g.addColorStop(1, '#ab7e2b')
    tCtx.fillStyle = g
    tCtx.fillText(ch, 0, 0)
    tCtx.restore()

    cursorX += cw + tracking
  })

  // 3. Transferir la textura real de fibras y pliegues del papel a las letras doradas
  tCtx.globalCompositeOperation = 'source-atop'
  tCtx.globalAlpha = 0.26
  tCtx.drawImage(blankBannerImg, 0, 2, w, h)
  tCtx.globalAlpha = 1
  tCtx.globalCompositeOperation = 'source-over'

  ctx.drawImage(textCanvas, 0, 0)
  return Texture.from(c)
}

/**
 * Distribuye a los invitados de forma continua y equilibrada a lo largo de todo el ancho de la playa
 * (incluyendo el centro frente al balcón) en Z5, sumando profundidad en la orilla del mar (Z3)
 * cuando ya hay una buena multitud adelante.
 */
function computeDancerSlots(totalCount) {
  if (totalCount <= 0) return []

  const shoreX = [235, 1045, 345, 935, 175, 1105, 395, 885]
  const shoreQuota =
    totalCount <= 10 ? 0 : Math.min(shoreX.length, Math.floor((totalCount - 9) * 0.4))
  const beachCount = totalCount - shoreQuota

  const beachItems = []
  if (beachCount === 1) {
    beachItems.push({ x: Math.round(STAGE_W / 2), spatialIdx: 0 })
  } else if (beachCount === 2) {
    beachItems.push(
      { x: Math.round(STAGE_W * 0.37), spatialIdx: 0 },
      { x: Math.round(STAGE_W * 0.63), spatialIdx: 1 }
    )
  } else {
    const margin = beachCount === 3 ? 290 : beachCount === 4 ? 225 : beachCount <= 6 ? 185 : 160
    const span = STAGE_W - margin * 2
    for (let j = 0; j < beachCount; j++) {
      const baseX = margin + (j / (beachCount - 1)) * span
      const jitter = beachCount > 4 ? ((j % 3) - 1) * 10 : 0
      beachItems.push({ x: Math.round(baseX + jitter), spatialIdx: j })
    }
  }

  // Asignar de centro hacia afuera alternando lados, manteniendo la cobertura uniforme en toda la playa
  const orderedBeach = [...beachItems].sort((a, b) => {
    const da = Math.abs(a.x - STAGE_W / 2)
    const db = Math.abs(b.x - STAGE_W / 2)
    return Math.abs(da - db) > 4 ? da - db : a.x - b.x
  })

  const slots = []
  for (let i = 0; i < totalCount; i++) {
    if (i < shoreQuota) {
      const sIdx = i % shoreX.length
      slots.push({
        plane: 'shore',
        x: shoreX[sIdx],
        y: 558 + (sIdx % 3) * 11,
        scaleFactor: 0.68 + (sIdx % 2) * 0.05
      })
    } else {
      const { x: bx, spatialIdx } = orderedBeach[i - shoreQuota]
      const rowOffset = (spatialIdx % 2) * 22 + (spatialIdx % 3 === 1 ? 6 : 0)
      const centerNorm = (bx - STAGE_W / 2) / 250
      const centerArc = Math.round(18 * Math.exp(-centerNorm * centerNorm))
      const by = Math.min(712, 666 + rowOffset + centerArc)
      slots.push({
        plane: 'beach',
        x: bx,
        y: by,
        scaleFactor: 0.9 + ((by - 666) / 50) * 0.1
      })
    }
  }
  return slots
}

const StageScene = forwardRef(function StageScene(
  {
    captures = [],
    protagonistsUrls = [],
    bannerTitle = '50 años de lealtad',
    protagonistNames = 'Bodas de Oro · 50 Años',
    dancerSize = 1.0,
    autoShrinkCrowd = true,
    highlightedId = null,
    celebratePulse = 0,
    parallaxInputRef = null,
    onStageError
  },
  ref
) {
  const hostRef = useRef(null)
  const appRef = useRef(null)
  const layersRef = useRef(null)
  const textureCacheRef = useRef(new Map())
  const sizingRef = useRef({ dancerSize: 1.0, autoShrinkCrowd: true })
  sizingRef.current = { dancerSize, autoShrinkCrowd }

  const stateRef = useRef({
    dancers: [],
    protagonistTextures: [],
    blankBannerImg: null,
    confetti: [],
    balconyHearts: [],
    camX: 0,
    camY: 0,
    planeX: STAGE_W * 0.48,
    planeActive: true,
    nextAutoPlaneAt: 0,
    highlightUntil: 0,
    highlightId: null,
    balconyToastUntil: 0
  })

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    let cancelled = false
    let initialized = false
    const app = new Application()

    async function setup() {
      try {
        await app.init({
          resizeTo: host,
          antialias: true,
          backgroundColor: 0x3f759c,
          resolution: Math.min(window.devicePixelRatio || 1, 2),
          autoDensity: true
        })
        initialized = true
        if (cancelled) {
          app.destroy(true, { children: true })
          return
        }
        appRef.current = app

        // Cargar todas las capas fotográficas del diorama de collage en paralelo
        const [
          skyTex,
          seaTex,
          sandShoreTex,
          sandFrontTex,
          balconyUpperTex,
          balconyLowerTex,
          biplaneTex,
          sunTex,
          palmTex,
          blankBannerImg
        ] = await Promise.all([
          loadImageTexture(assetUrl('stage/layer-sky.jpg')),
          loadImageTexture(assetUrl('stage/layer-sea.png')),
          loadImageTexture(assetUrl('stage/layer-sand.png')),
          loadImageTexture(assetUrl('stage/layer-sand-front.png')),
          loadImageTexture(assetUrl('stage/layer-balcony-upper.png')),
          loadImageTexture(assetUrl('stage/layer-balcony-lower.png')),
          loadImageTexture(assetUrl('stage/layer-biplane.png')),
          loadImageTexture(assetUrl('stage/layer-sun.png')),
          loadImageTexture(assetUrl('stage/layer-palm.png')),
          loadRawImage(assetUrl('stage/layer-balcony-banner.png'))
        ])

        if (cancelled) {
          app.destroy(true, { children: true })
          return
        }

        host.replaceChildren(app.canvas)

        const world = new Container()
        app.stage.addChild(world)

        // 7 Planos de Profundidad en el eje Z (estética diorama de papel artesanal)
        const z0Sky = new Container()         // z = 0.08: Cielo pintado + nubes de papel rasgado
        const z05Sun = new Container()        // z = 0.16: Sol de Mayo en relieve dorado móvil
        const z1Plane = new Container()       // z = 0.25: Biplano de papel + cartel «50 años de lealtad»
        const z2Sea = new Container()         // z = 0.38: Olas del Mar Caribe en tiras de papel rasgado
        const z3Shore = new Container()       // z = 0.56: Orilla de espuma/arena + palmeras medias + invitados lejanos
        const z4Balcony = new Container()     // z = 0.76: Balcón barroco Casa Rosada + Pareja Protagonista
        const z5Beach = new Container()       // z = 0.98: Duna delantera de papel + invitados cercanos
        const z6Foreground = new Container()  // z = 1.32: Grandes palmeras botánicas con heliconias y flores
        const z7Confetti = new Container()    // Papelitos recortados

        world.addChild(
          z0Sky,
          z05Sun,
          z1Plane,
          z2Sea,
          z3Shore,
          z4Balcony,
          z5Beach,
          z6Foreground,
          z7Confetti
        )

        // --- Z0: Cielo de papel pintado (sobredimensionado para cubrir todo el recorrido Parallax) ---
        const skySprite = new Sprite(skyTex)
        skySprite.anchor.set(0.5, 0)
        skySprite.x = STAGE_W / 2
        skySprite.y = -18
        skySprite.scale.set(1.08)
        z0Sky.addChild(skySprite)

        // --- Z0.5: Sol de Mayo dorado en relieve recorriendo el cielo ---
        const sunContainer = new Container()
        const sunSprite = new Sprite(sunTex)
        sunSprite.anchor.set(0.5, 0.5)
        sunSprite.scale.set(0.68)
        sunContainer.addChild(sunSprite)
        z05Sun.addChild(sunContainer)

        // --- Z1: Biplano de papel remolcando el cartel «♥ 50 años de lealtad ♥» ---
        const planeRig = new Container()
        const biplaneSprite = new Sprite(biplaneTex)
        biplaneSprite.anchor.set(0.22, 0.5)
        biplaneSprite.scale.set(0.76)

        // Parche opcional solo si cambian el texto del cartel desde Ajustes
        const customBannerOverlay = new Sprite(Texture.EMPTY)
        customBannerOverlay.anchor.set(0.5, 0.5)
        customBannerOverlay.x = 398 * 0.76
        customBannerOverlay.y = 4 * 0.76
        customBannerOverlay.scale.set(0.76)
        customBannerOverlay.visible = false

        planeRig.addChild(biplaneSprite, customBannerOverlay)
        z1Plane.addChild(planeRig)

        // --- Z2: Mar Caribe en papel rasgado ---
        const seaSprite = new Sprite(seaTex)
        seaSprite.anchor.set(0.5, 0)
        seaSprite.x = STAGE_W / 2
        seaSprite.y = 355
        seaSprite.scale.set(1.1)
        const sunSeaGlint = new Graphics()
        z2Sea.addChild(seaSprite, sunSeaGlint)

        // --- Z3: Orilla de playa + Palmeras de distancia media + Invitados lejanos ---
        const shoreSprite = new Sprite(sandShoreTex)
        shoreSprite.anchor.set(0.5, 0)
        shoreSprite.x = STAGE_W / 2
        shoreSprite.y = 512
        shoreSprite.scale.set(1.12)
        z3Shore.addChild(shoreSprite)

        const midPalmLeft = new Sprite(palmTex)
        midPalmLeft.anchor.set(0.48, 0.96)
        midPalmLeft.x = 205
        midPalmLeft.y = 595
        midPalmLeft.scale.set(0.52, 0.52)

        const midPalmRight = new Sprite(palmTex)
        midPalmRight.anchor.set(0.48, 0.96)
        midPalmRight.x = STAGE_W - 205
        midPalmRight.y = 595
        midPalmRight.scale.set(-0.52, 0.52)

        const dancersShoreLayer = new Container()
        dancersShoreLayer.sortableChildren = true
        z3Shore.addChild(midPalmLeft, midPalmRight, dancersShoreLayer)

        // --- Z4: El Balcón Barroco de la Casa Rosada con los Protagonistas ---
        // Eje exacto de simetría arquitectónica medido en layer-balcony.png (711×414): ratio X = 0.449
        const balconyScale = 0.88
        const balconyRoot = new Container()
        balconyRoot.x = STAGE_W / 2
        balconyRoot.y = 626

        const balconyAura = new Graphics()
        const balconyProtagonistsLayer = new Container()
        stateRef.current.blankBannerImg = blankBannerImg

        // Parte superior del balcón (arco barroco): va DETRÁS de la foto para no cortar nunca las cabezas
        const balconyUpperSprite = new Sprite(balconyUpperTex)
        balconyUpperSprite.anchor.set(0.449, 1)
        balconyUpperSprite.scale.set(balconyScale)

        // Parte inferior del balcón (baranda salmón, arreglos de rosas y base floral): va DELANTE de la cintura
        const balconyLowerSprite = new Sprite(balconyLowerTex)
        balconyLowerSprite.anchor.set(0.449, 1)
        balconyLowerSprite.scale.set(balconyScale)

        const balconyPlaqueSprite = new Sprite(
          buildHandmadeBalconyBannerTexture(blankBannerImg, protagonistNames)
        )
        balconyPlaqueSprite.anchor.set(0.5, 0.5)
        balconyPlaqueSprite.x = 0
        balconyPlaqueSprite.y = -152 * balconyScale
        balconyPlaqueSprite.scale.set(balconyScale * 0.86)

        // Corazones de papel recortado flotando desde el balcón durante el saludo
        const balconyHeartsLayer = new Container()
        const balconyHearts = Array.from({ length: 9 }, (_, idx) => {
          const hG = new Graphics()
          const isGold = idx % 3 === 0
          hG.moveTo(0, 9)
            .bezierCurveTo(-11, 2, -12, -7, -5.5, -8)
            .bezierCurveTo(-2, -9, 0, -5.5, 0, -3.5)
            .bezierCurveTo(0, -5.5, 2, -9, 5.5, -8)
            .bezierCurveTo(12, -7, 11, 2, 0, 9)
            .closePath()
            .fill(isGold ? 0xe5b244 : 0xcf4c42)
            .stroke({ width: 1.6, color: 0xf6ebd2 })
          hG.visible = false
          balconyHeartsLayer.addChild(hG)
          return {
            sprite: hG,
            xOffset: ((idx % 5) - 2) * 38,
            y: -250 - idx * 20,
            vy: 0.55 + Math.random() * 0.5,
            phase: idx * 0.9
          }
        })
        stateRef.current.balconyHearts = balconyHearts

        // Orden en Z dentro del balcón:
        // 1. Arco superior (atrás) -> 2. Aura -> 3. Foto de los Agasajados (en medio, cabezas libres) -> 4. Baranda y rosas (adelante)
        balconyRoot.addChild(
          balconyUpperSprite,
          balconyAura,
          balconyProtagonistsLayer,
          balconyLowerSprite,
          balconyPlaqueSprite,
          balconyHeartsLayer
        )
        z4Balcony.addChild(balconyRoot)

        // --- Z5: Duna delantera de arena de papel + Invitados cercanos ---
        const frontSandSprite = new Sprite(sandFrontTex)
        frontSandSprite.anchor.set(0.5, 0)
        frontSandSprite.x = STAGE_W / 2
        frontSandSprite.y = 578
        frontSandSprite.scale.set(1.16)

        const spotlightGraphic = new Graphics()
        const dancersBeachLayer = new Container()
        dancersBeachLayer.sortableChildren = true
        z5Beach.addChild(frontSandSprite, spotlightGraphic, dancersBeachLayer)

        // --- Z6: Primerísimo plano Parallax (Palmeras botánicas gigantes con heliconias y flores) ---
        const fgPalmLeft = new Sprite(palmTex)
        fgPalmLeft.anchor.set(0.42, 0.97)
        fgPalmLeft.x = 76
        fgPalmLeft.y = STAGE_H + 34
        fgPalmLeft.scale.set(1.03, 1.03)

        const fgPalmRight = new Sprite(palmTex)
        fgPalmRight.anchor.set(0.42, 0.97)
        fgPalmRight.x = STAGE_W - 76
        fgPalmRight.y = STAGE_H + 34
        fgPalmRight.scale.set(-1.03, 1.03)

        z6Foreground.addChild(fgPalmLeft, fgPalmRight)

        // --- Z7: Papelitos recortados de collage ---
        const confettiItems = Array.from({ length: 46 }, (_, i) => {
          const piece = new Graphics()
          const color = PAPER_CONFETTI_COLORS[i % PAPER_CONFETTI_COLORS.length]
          piece
            .moveTo(-5.5, -3.5)
            .lineTo(4.5, -4.5)
            .lineTo(6, 3.5)
            .lineTo(-3.5, 5.5)
            .closePath()
            .fill(color)
            .stroke({ width: 1.1, color: 0xf6ebd2 })
          z7Confetti.addChild(piece)
          return {
            sprite: piece,
            x: Math.random() * STAGE_W,
            y: Math.random() * STAGE_H,
            vy: 0.65 + Math.random() * 1.1,
            phase: Math.random() * Math.PI * 2,
            spinStep: (Math.random() - 0.5) * 0.22
          }
        })
        stateRef.current.confetti = confettiItems
        stateRef.current.balconyToastUntil = performance.now() + 8500

        layersRef.current = {
          world,
          parallaxPlanes: [
            { container: z0Sky, z: 0.08 },
            { container: z05Sun, z: 0.16 },
            { container: z1Plane, z: 0.25 },
            { container: z2Sea, z: 0.38 },
            { container: z3Shore, z: 0.56 },
            { container: z4Balcony, z: 0.76 },
            { container: z5Beach, z: 0.98 },
            { container: z6Foreground, z: 1.32 }
          ],
          sunContainer,
          sunSprite,
          sunSeaGlint,
          planeRig,
          customBannerOverlay,
          seaSprite,
          midPalmLeft,
          midPalmRight,
          fgPalmLeft,
          fgPalmRight,
          balconyScale,
          balconyAura,
          balconyProtagonistsLayer,
          balconyPlaqueSprite,
          dancersShoreLayer,
          dancersBeachLayer,
          spotlightGraphic
        }

        // Aplicar banner personalizado inicial si corresponde
        const normTitle = (bannerTitle || '').trim().toLowerCase()
        if (normTitle && normTitle !== '50 años de lealtad') {
          customBannerOverlay.texture = buildCustomBannerOverlayTexture(bannerTitle)
          customBannerOverlay.visible = true
        }

        // Loop principal de animación (Parallax 3D + Stop-Motion Collage)
        app.ticker.add(() => {
          const L = layersRef.current
          if (!L) return

          const screenW = app.screen.width
          const screenH = app.screen.height
          if (!screenW || !screenH) return

          const scale = Math.max(screenW / STAGE_W, screenH / STAGE_H)
          L.world.scale.set(scale)
          L.world.x = (screenW - STAGE_W * scale) / 2
          L.world.y = (screenH - STAGE_H * scale) / 2

          const now = performance.now()
          const tSec = now / 1000
          const stopStep = Math.floor(now / 165)
          const tStop = stopStep * 0.44
          const st = stateRef.current

          // 1. Desplazamiento Parallax suave en eje Z (brisa marina continua + reacción a persona en cabina)
          const inputX = parallaxInputRef?.current?.x || 0
          const inputY = parallaxInputRef?.current?.y || 0
          const targetCamX = Math.sin(tSec * 0.34) * 32 + inputX * 26
          const targetCamY = Math.cos(tSec * 0.24) * 7 + inputY * 5

          st.camX += (targetCamX - st.camX) * 0.045
          st.camY += (targetCamY - st.camY) * 0.045

          L.parallaxPlanes.forEach(p => {
            p.container.x = -st.camX * p.z
            p.container.y = -st.camY * p.z * 0.4
          })

          // 2. Sol de Mayo moviéndose por el cielo en un arco amplio + rotación serena de sus rayos
          const sunOrbit = Math.sin(tSec * 0.09)
          const sunX = STAGE_W * 0.54 + sunOrbit * 350
          const sunY = 124 + sunOrbit * sunOrbit * 62
          L.sunContainer.x = sunX
          L.sunContainer.y = sunY
          L.sunSprite.rotation = tSec * 0.095

          // 3. Avioneta de papel cruzando el cielo con la banderola «50 años de lealtad»
          if (!st.planeActive && now >= st.nextAutoPlaneAt) {
            st.planeActive = true
            st.planeX = STAGE_W + 220
          }
          if (st.planeActive) {
            st.planeX -= 1.75
            L.planeRig.visible = true
            L.planeRig.x = st.planeX
            L.planeRig.y = 104 + Math.sin(tSec * 1.8) * 7
            L.planeRig.rotation = Math.sin(tSec * 2.1) * 0.022

            if (st.planeX < -680) {
              st.planeActive = false
              st.nextAutoPlaneAt = now + 7500
            }
          } else {
            L.planeRig.visible = false
          }

          // 4. Vaivén de las olas de papel del Mar Caribe + reflejos dorados siguiendo al Sol
          L.seaSprite.x = STAGE_W / 2 + Math.sin(tSec * 1.05) * 14
          L.seaSprite.y = 355 + Math.cos(tSec * 1.35) * 3.5

          L.sunSeaGlint.clear()
          for (let s = 0; s < 6; s++) {
            const sy = 382 + s * 22
            const sw = (28 + s * 11) * (0.85 + Math.sin(tSec * 2.8 + s) * 0.15)
            const sx = sunX + Math.sin(tSec * 2.2 + s * 1.2) * 9
            L.sunSeaGlint
              .roundRect(sx - sw / 2, sy, sw, 3.5, 2)
              .fill({ color: 0xf9e29c, alpha: 0.42 - s * 0.05 })
          }

          // 5. Brisa tropical en las palmeras medias (Z3) y gigantes de primer plano (Z6)
          L.midPalmLeft.rotation = Math.sin(tSec * 1.35) * 0.028
          L.midPalmRight.rotation = -Math.sin(tSec * 1.35 + 0.9) * 0.028
          L.fgPalmLeft.rotation = Math.sin(tSec * 1.15 + 0.4) * 0.032
          L.fgPalmRight.rotation = -Math.sin(tSec * 1.15 + 1.4) * 0.032

          // 6. Protagonismo de la Pareja en el Balcón Barroco (Z4)
          if (now > st.balconyToastUntil + 16000) {
            st.balconyToastUntil = now + 6500
          }
          const toastActive = now < st.balconyToastUntil

          L.balconyAura.clear()
          const archCenterY = -275 * L.balconyScale
          if (toastActive && st.protagonistTextures.length > 0) {
            L.balconyAura
              .circle(0, archCenterY, 96 * (1 + Math.sin(tSec * 3.5) * 0.04))
              .fill({ color: 0xfae7b0, alpha: 0.2 })
          }

          L.balconyProtagonistsLayer.children.forEach(child => {
            if (child._isProtagonist) {
              const pTexs = st.protagonistTextures
              if (pTexs.length > 0) {
                const interval = pTexs.length <= 2 ? 1800 : 255
                child.texture = pTexs[Math.floor(now / interval) % pTexs.length]
                const maxW = 305 * L.balconyScale
                const maxH = 260 * L.balconyScale
                const baseSc = Math.min(
                  maxW / Math.max(1, child.texture.width),
                  maxH / Math.max(1, child.texture.height)
                )
                const boost = toastActive ? 1.05 + Math.sin(tSec * 4.5) * 0.02 : 1
                child.scale.set(baseSc * boost)
              }
              child.x = Math.sin(tStop * 1.1) * 3
              // Apoyados detrás de toda la altura de los balaustres salmón, con las cabezas delante del arco superior
              child.y = -164 * L.balconyScale - Math.abs(Math.sin(tStop * 1.3)) * (toastActive ? 5 : 2.5)
              child.rotation = Math.sin(tStop) * (toastActive ? 0.045 : 0.025)
            }
          })

          // Leve balanceo artesanal de papel en el cartel del balcón
          L.balconyPlaqueSprite.rotation = Math.sin(tStop * 0.75) * 0.008

          st.balconyHearts.forEach(bh => {
            if (!toastActive && bh.y < -255) {
              bh.sprite.visible = false
              return
            }
            bh.sprite.visible = true
            bh.y -= bh.vy
            if (bh.y < -395) bh.y = -235
            bh.sprite.x = bh.xOffset + Math.sin(tSec * 2.4 + bh.phase) * 12
            bh.sprite.y = bh.y
            bh.sprite.alpha = Math.max(0, Math.min(1, (-225 - bh.y) / 30, (bh.y + 395) / 45))
          })

          // 7. Invitados recortados bailando entre Z3 (orilla) y Z5 (arena)
          //    Empiezan bien grandes (~385px de alto) y se van achicando progresivamente al llenarse la playa
          L.spotlightGraphic.clear()
          const count = st.dancers.length
          if (count > 0) {
            const { dancerSize: userScale, autoShrinkCrowd: shouldShrink } = sizingRef.current
            const crowdFactor = shouldShrink ? 1 / (1 + Math.max(0, count - 2) * 0.038) : 1
            const dynamicScale = crowdFactor * (userScale || 1)

            st.dancers.forEach(d => {
              const frameIdx = Math.floor((now + d.phaseMs) / 235) % d.textures.length
              const tex = d.textures[frameIdx]
              d.sprite.texture = tex

              const maxH = 385 * d.slot.scaleFactor * dynamicScale
              const maxW = 335 * d.slot.scaleFactor * dynamicScale
              const baseScale = Math.min(
                maxW / Math.max(1, tex.width),
                maxH / Math.max(1, tex.height)
              )

              const dancerStep = Math.floor((now + d.phaseMs) / 165)
              const bounce = (dancerStep % 2) * (5 + d.slot.scaleFactor * 4)
              const tilt =
                (dancerStep % 4 === 0 ? 1 : dancerStep % 4 === 2 ? -1 : 0) * 0.06

              d.container.x = d.slot.x
              d.container.y = d.slot.y
              d.container.zIndex = Math.round(d.slot.y)

              d.shadow.clear()
              const shW = Math.max(18, tex.width * baseScale * 0.36)
              d.shadow
                .ellipse(2, 0, shW, shW * 0.22)
                .fill({ color: 0x3e2112, alpha: 0.34 })

              d.sprite.y = -bounce
              d.sprite.rotation = tilt
              d.sprite.scale.set(baseScale)

              if (st.highlightId === d.id && now < st.highlightUntil) {
                L.spotlightGraphic
                  .moveTo(STAGE_W / 2, 375)
                  .lineTo(d.slot.x - shW * 1.45, d.slot.y + 5)
                  .lineTo(d.slot.x + shW * 1.45, d.slot.y + 5)
                  .closePath()
                  .fill({ color: 0xfaecc0, alpha: 0.22 })
                L.spotlightGraphic
                  .ellipse(d.slot.x, d.slot.y, shW * 1.45, shW * 0.34)
                  .fill({ color: 0xe6b54a, alpha: 0.4 })
              }
            })

            L.dancersShoreLayer.sortChildren()
            L.dancersBeachLayer.sortChildren()
          }

          // 8. Papelitos recortados
          const burstActive = now < st.highlightUntil || toastActive
          st.confetti.forEach((p, idx) => {
            p.sprite.visible = burstActive || idx < 14
            if (!p.sprite.visible) return
            p.y += p.vy * (burstActive ? 1.5 : 0.8)
            if (p.y > STAGE_H + 14) {
              p.y = -12
              p.x = Math.random() * STAGE_W
            }
            p.sprite.x = p.x + Math.sin(tStop + p.phase) * 11
            p.sprite.y = p.y
            p.sprite.rotation = Math.floor(tStop + idx) * p.spinStep
          })
        })
      } catch (err) {
        if (!cancelled) onStageError?.(err)
      }
    }

    setup()

    return () => {
      cancelled = true
      appRef.current = null
      for (const entry of textureCacheRef.current.values()) {
        entry.textures.forEach(t => t.destroy(true))
      }
      textureCacheRef.current.clear()
      stateRef.current.protagonistTextures.forEach(t => t.destroy(true))
      stateRef.current.protagonistTextures = []
      if (initialized) {
        app.destroy(true, { children: true })
      }
      layersRef.current = null
    }
  }, [])

  useImperativeHandle(
    ref,
    () => ({
      async capturePosterBlob() {
        const app = appRef.current
        if (!app) throw new Error('El escenario aún se está cargando.')
        app.renderer.render(app.stage)
        const extracted = app.renderer.extract.canvas(app.stage)
        return new Promise((resolve, reject) => {
          extracted.toBlob(blob => {
            if (blob) resolve(blob)
            else reject(new Error('No se pudo generar la imagen PNG del escenario.'))
          }, 'image/png')
        })
      },

      async recordStageVideoBlob({ durationMs = 8000, onProgress } = {}) {
        const app = appRef.current
        if (!app?.canvas?.captureStream || typeof MediaRecorder === 'undefined') {
          throw new Error('Este navegador no soporta grabación directa de video del lienzo.')
        }

        // Disparar pasada festiva de la avioneta y saludo del balcón durante el video
        const st = stateRef.current
        st.balconyToastUntil = performance.now() + durationMs + 500
        st.planeActive = true
        st.planeX = STAGE_W * 0.86

        const candidates = [
          { mime: 'video/mp4;codecs=avc1', ext: 'mp4' },
          { mime: 'video/mp4', ext: 'mp4' },
          { mime: 'video/webm;codecs=vp9', ext: 'webm' },
          { mime: 'video/webm', ext: 'webm' }
        ]
        const chosen =
          candidates.find(c => MediaRecorder.isTypeSupported(c.mime)) || {
            mime: '',
            ext: 'webm'
          }

        const stream = app.canvas.captureStream(30)
        const recorder = new MediaRecorder(
          stream,
          chosen.mime
            ? { mimeType: chosen.mime, videoBitsPerSecond: 6_000_000 }
            : { videoBitsPerSecond: 6_000_000 }
        )

        const chunks = []
        recorder.ondataavailable = e => {
          if (e.data && e.data.size > 0) chunks.push(e.data)
        }

        return new Promise((resolve, reject) => {
          const startedAt = Date.now()
          const progTimer = setInterval(() => {
            const elapsed = Date.now() - startedAt
            const pct = Math.min(99, Math.round((elapsed / durationMs) * 100))
            const secs = Math.min(Math.ceil(durationMs / 1000), Math.ceil(elapsed / 1000))
            onProgress?.(`Grabando escenario en vivo (${secs}s / ${Math.round(durationMs / 1000)}s · ${pct}%)…`)
          }, 250)

          recorder.onerror = err => {
            clearInterval(progTimer)
            stream.getTracks().forEach(t => t.stop())
            reject(err?.error || new Error('Error durante la grabación de video.'))
          }

          recorder.onstop = () => {
            clearInterval(progTimer)
            stream.getTracks().forEach(t => t.stop())
            const finalMime = recorder.mimeType || chosen.mime || 'video/webm'
            const ext = finalMime.includes('mp4') ? 'mp4' : 'webm'
            resolve({
              blob: new Blob(chunks, { type: finalMime }),
              mimeType: finalMime,
              extension: ext
            })
          }

          recorder.start(250)
          setTimeout(() => {
            if (recorder.state !== 'inactive') recorder.stop()
          }, durationMs)
        })
      }
    }),
    []
  )

  // Actualizar cartel de la avioneta con debounce suave al escribir
  useEffect(() => {
    const timer = setTimeout(() => {
      const L = layersRef.current
      if (!L) return
      const norm = (bannerTitle || '').trim().toLowerCase()
      const prev = L.customBannerOverlay.texture
      if (!norm || norm === '50 años de lealtad') {
        L.customBannerOverlay.visible = false
      } else {
        L.customBannerOverlay.texture = buildCustomBannerOverlayTexture(bannerTitle)
        L.customBannerOverlay.visible = true
        if (prev && prev !== Texture.EMPTY) prev.destroy(true)
      }
    }, 130)
    return () => clearTimeout(timer)
  }, [bannerTitle])

  // Actualizar cartel de papel artesanal en el Balcón con debounce suave al escribir
  useEffect(() => {
    const timer = setTimeout(() => {
      const L = layersRef.current
      const blankImg = stateRef.current.blankBannerImg
      if (!L || !blankImg) return
      const prev = L.balconyPlaqueSprite.texture
      const clean = (protagonistNames || '').trim()
      if (!clean) {
        L.balconyPlaqueSprite.visible = false
      } else {
        L.balconyPlaqueSprite.texture = buildHandmadeBalconyBannerTexture(blankImg, clean)
        L.balconyPlaqueSprite.visible = true
        if (prev && prev !== Texture.EMPTY) prev.destroy(true)
      }
    }, 130)
    return () => clearTimeout(timer)
  }, [protagonistNames])

  // Festejo del Balcón + paso de la avioneta al entrar invitados o dispararse desde Opciones
  useEffect(() => {
    if (!highlightedId && !celebratePulse) return
    const now = performance.now()
    if (highlightedId) {
      stateRef.current.highlightId = highlightedId
      stateRef.current.highlightUntil = now + 7500
    }
    stateRef.current.balconyToastUntil = now + 8000
    if (!stateRef.current.planeActive) {
      stateRef.current.planeActive = true
      stateRef.current.planeX = STAGE_W + 200
    }
  }, [highlightedId, celebratePulse])

  // Sincronizar Protagonistas detrás de los balaustres del Balcón Barroco
  useEffect(() => {
    let active = true
    async function updateBalcony() {
      for (let tries = 0; tries < 30 && !layersRef.current && active; tries++) {
        await new Promise(r => setTimeout(r, 60))
      }
      const L = layersRef.current
      if (!active || !L) return

      L.balconyProtagonistsLayer.removeChildren()
      stateRef.current.protagonistTextures.forEach(t => t.destroy(true))
      stateRef.current.protagonistTextures = []

      const urlsToLoad =
        protagonistsUrls && protagonistsUrls.length > 0
          ? protagonistsUrls
          : [assetUrl('stage/protagonists-default.png')]

      try {
        const texs = await Promise.all(urlsToLoad.map(loadCollageCutoutTexture))
        if (!active) {
          texs.forEach(t => t.destroy(true))
          return
        }
        stateRef.current.protagonistTextures = texs
        const sp = new Sprite(texs[0])
        sp.anchor.set(0.5, 1)
        sp._isProtagonist = true
        L.balconyProtagonistsLayer.addChild(sp)
      } catch (e) {
        console.warn('No se pudo cargar foto del balcón:', e)
      }
    }

    updateBalcony()
    return () => {
      active = false
    }
  }, [protagonistsUrls])

  // Sincronizar invitados en Z3 (orilla) y Z5 (arena) con caché de texturas en GPU
  useEffect(() => {
    let active = true
    async function syncDancers() {
      for (let tries = 0; tries < 30 && !layersRef.current && active; tries++) {
        await new Promise(r => setTimeout(r, 60))
      }
      const L = layersRef.current
      if (!active || !L) return

      try {
        const cache = textureCacheRef.current
        const activeIds = new Set(captures.map(c => c.id))

        for (const [cachedId, entry] of cache.entries()) {
          if (!activeIds.has(cachedId)) {
            entry.textures.forEach(t => t.destroy(true))
            cache.delete(cachedId)
          }
        }

        const slots = computeDancerSlots(captures.length)
        const loaded = await Promise.all(
          captures.map(async (item, idx) => {
            const urlsKey = item.urls.join('|')
            let entry = cache.get(item.id)
            if (!entry || entry.key !== urlsKey) {
              if (entry) entry.textures.forEach(t => t.destroy(true))
              const textures = await Promise.all(item.urls.map(loadCollageCutoutTexture))
              entry = { key: urlsKey, textures }
              cache.set(item.id, entry)
            }
            return {
              id: item.id,
              textures: entry.textures,
              slot: slots[idx],
              phaseMs: (idx * 190) % 700
            }
          })
        )
        if (!active) return

        L.dancersShoreLayer.removeChildren()
        L.dancersBeachLayer.removeChildren()

        stateRef.current.dancers = loaded.map(d => {
          const container = new Container()
          const shadow = new Graphics()
          const sprite = new Sprite(d.textures[0])
          sprite.anchor.set(0.5, 1)
          container.addChild(shadow, sprite)

          if (d.slot.plane === 'shore') {
            L.dancersShoreLayer.addChild(container)
          } else {
            L.dancersBeachLayer.addChild(container)
          }
          return { ...d, container, shadow, sprite }
        })
      } catch (err) {
        if (active) onStageError?.(err)
      }
    }

    syncDancers()
    return () => {
      active = false
    }
  }, [captures])

  return (
    <div
      className="pixi-stage-host"
      ref={hostRef}
      aria-label="Diorama Parallax de collage artesanal con playa, palmeras, avioneta y balcón"
    />
  )
})

export default StageScene
