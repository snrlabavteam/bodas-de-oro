import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import StageScene from './StageScene'
import VictoryGuide, { VictoryHandIllustration } from './VictoryGuide'
import { createLocalVisionEngine } from './vision'
import {
  DEFAULT_SETTINGS,
  broadcastChange,
  clearAllCaptures,
  deleteCaptureRecord,
  frameToUrl,
  loadAllCaptures,
  loadProtagonistsFrames,
  loadSettings,
  saveCaptureRecord,
  saveProtagonistsFrames,
  saveSettingsSnapshot,
  subscribeChanges
} from './storage'
import {
  buildBackupJsonBlob,
  buildStandaloneInteractiveHtmlBlob,
  canNativeShareFiles,
  nativeShareFile,
  restoreBackupJsonFile,
  triggerDownload
} from './shareStage'

const SHOTS = 3
const POSE_PAUSE_MS = 520
const GESTURE_HOLD_MS = 550
const INSTRUCT_IDLE_TIMEOUT_MS = 12000
const MOTION_REOPEN_COOLDOWN_MS = 3500
const CONTROLS_HIDE_DELAY_MS = 2400

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function nextFrame() {
  return new Promise(resolve => requestAnimationFrame(resolve))
}

function revokeUrls(urls) {
  if (!Array.isArray(urls)) return
  urls.forEach(u => {
    if (typeof u === 'string' && u.startsWith('blob:')) {
      URL.revokeObjectURL(u)
    }
  })
}

function timestampSlug() {
  return new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
}

export default function App() {
  const isStageOnlyWindow = useMemo(() => {
    if (typeof window === 'undefined') return false
    return new URLSearchParams(window.location.search).get('view') === 'stage'
  }, [])

  const stageRef = useRef(null)
  const boothModalRef = useRef(null)
  const interactingWindowRef = useRef(false)
  const videoRef = useRef(null)
  const streamRef = useRef(null)
  const engineRef = useRef(null)
  const capturingRef = useRef(false)
  const settingsRef = useRef(DEFAULT_SETTINGS)
  const saveTimerRef = useRef(null)
  const cameraActiveRef = useRef(false)
  const screenLayoutRef = useRef('split')
  const boothPhaseRef = useRef('idle')
  const uiModalOpenRef = useRef(false)
  const controlsVisibleRef = useRef(false)
  const controlsHoverRef = useRef(false)
  const lastMotionAtRef = useRef(0)
  const motionCooldownUntilRef = useRef(0)
  const motionPrevFrameRef = useRef(null)
  const motionCanvasRef = useRef(null)
  const parallaxInputRef = useRef({ x: 0, y: 0 })

  const captureUrlCacheRef = useRef(new Map())
  const protagonistUrlsRef = useRef([])
  const previewUrlsRef = useRef([])

  const [screenLayout, setScreenLayout] = useState('split') // 'split' (1 pantalla) | 'booth' (2 pantallas)
  const [boothPhase, setBoothPhase] = useState('idle') // 'idle' | 'instruct' | 'active'
  const [controlsVisible, setControlsVisible] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [operatorOpen, setOperatorOpen] = useState(false)
  const [shareModalOpen, setShareModalOpen] = useState(false)

  const [exportBusy, setExportBusy] = useState(false)
  const [exportStatus, setExportStatus] = useState('')
  const [lastExported, setLastExported] = useState(null) // { blob, filename, label, canShare }

  const [devices, setDevices] = useState([])
  const [deviceId, setDeviceId] = useState('')
  const [cameraActive, setCameraActive] = useState(false)
  const [cameraFocusInfo, setCameraFocusInfo] = useState({
    modes: [],
    activeMode: 'auto',
    distanceRange: null,
    manualDistance: 0,
    resolution: ''
  })
  const [visionReady, setVisionReady] = useState(false)
  const [rmbgAvailable, setRmbgAvailable] = useState(false)
  const [modelStatus, setModelStatus] = useState('Iniciando visión local…')
  const [status, setStatus] = useState('Activá la cámara para comenzar la fiesta.')

  const [gestureDetected, setGestureDetected] = useState(false)
  const [holdProgress, setHoldProgress] = useState(0)
  const [isCapturing, setIsCapturing] = useState(false)
  const [countdownInfo, setCountdownInfo] = useState(null)
  const [lastPreviewUrls, setLastPreviewUrls] = useState([])

  const [captures, setCaptures] = useState([])
  const [highlightedId, setHighlightedId] = useState(null)
  const [celebratePulse, setCelebratePulse] = useState(0)
  const [settings, setSettings] = useState(DEFAULT_SETTINGS)
  const [protagonistsUrls, setProtagonistsUrls] = useState([])
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [viewport, setViewport] = useState(() => ({
    vw: typeof window !== 'undefined' ? window.innerWidth : 1280,
    vh: typeof window !== 'undefined' ? window.innerHeight : 720
  }))

  settingsRef.current = settings
  cameraActiveRef.current = cameraActive
  screenLayoutRef.current = screenLayout
  boothPhaseRef.current = boothPhase
  uiModalOpenRef.current = operatorOpen || shareModalOpen
  controlsVisibleRef.current = controlsVisible

  const refreshFromStorage = useCallback(
    async (maybeHighlightId = null, { reloadSettings = true, reloadProtagonists = false } = {}) => {
      const [rows, savedSettings, savedProt] = await Promise.all([
        loadAllCaptures(24),
        reloadSettings ? loadSettings() : Promise.resolve(null),
        reloadProtagonists ? loadProtagonistsFrames() : Promise.resolve(undefined)
      ])

      // No pisar lo que el operador esté tipeando si el panel de Ajustes está abierto
      if (savedSettings && !uiModalOpenRef.current) {
        setSettings(savedSettings)
      } else if (savedSettings && reloadSettings && !saveTimerRef.current) {
        setSettings(savedSettings)
      }

      if (savedProt !== undefined) {
        revokeUrls(protagonistUrlsRef.current)
        if (Array.isArray(savedProt) && savedProt.length > 0) {
          const nextProtUrls = savedProt.map(frameToUrl).filter(Boolean)
          protagonistUrlsRef.current = nextProtUrls
          setProtagonistsUrls(nextProtUrls)
        } else {
          protagonistUrlsRef.current = []
          setProtagonistsUrls([])
        }
      }

      const activeIds = new Set(rows.map(r => r.id))
      const cache = captureUrlCacheRef.current
      for (const [cachedId, urls] of cache.entries()) {
        if (!activeIds.has(cachedId)) {
          revokeUrls(urls)
          cache.delete(cachedId)
        }
      }

      const mapped = rows
        .map(row => {
          let urls = cache.get(row.id)
          if (!urls || urls.length === 0) {
            urls = (row.frames || []).map(frameToUrl).filter(Boolean)
            cache.set(row.id, urls)
          }
          return {
            id: row.id,
            createdAt: row.createdAt,
            urls
          }
        })
        .filter(item => item.urls.length > 0)

      setCaptures(mapped)
      if (maybeHighlightId) {
        setHighlightedId(maybeHighlightId)
        setCelebratePulse(Date.now())
      }
    },
    []
  )

  useEffect(() => {
    refreshFromStorage(null, { reloadSettings: true, reloadProtagonists: true })
    const unsubscribe = subscribeChanges(msg => {
      if (msg?.type === 'celebrate-flyby') {
        setCelebratePulse(Date.now())
        return
      }
      if (msg?.type === 'protagonists-updated') {
        refreshFromStorage(null, { reloadSettings: false, reloadProtagonists: true })
        return
      }
      if (msg?.type === 'settings-updated') {
        refreshFromStorage(null, { reloadSettings: true, reloadProtagonists: false })
        return
      }
      refreshFromStorage(msg?.payload?.addedId || null, {
        reloadSettings: false,
        reloadProtagonists: Boolean(msg?.payload?.restored)
      })
    })
    return () => {
      unsubscribe()
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      for (const urls of captureUrlCacheRef.current.values()) {
        revokeUrls(urls)
      }
      captureUrlCacheRef.current.clear()
      revokeUrls(protagonistUrlsRef.current)
      revokeUrls(previewUrlsRef.current)
    }
  }, [refreshFromStorage])

  /**
   * Actualización 100% síncrona de React (respuesta inmediata al escribir o arrastrar sliders)
   * con guardado en segundo plano debounced en IndexedDB.
   */
  const updateSetting = useCallback(patch => {
    setSettings(prev => {
      const next = { ...prev, ...patch }
      settingsRef.current = next
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null
        saveSettingsSnapshot(next).catch(err =>
          console.warn('No se pudo persistir ajuste en IndexedDB:', err)
        )
      }, 220)
      return next
    })
  }, [])

  // Screen Wake Lock
  useEffect(() => {
    let wakeLock = null
    async function acquireWakeLock() {
      if (!('wakeLock' in navigator) || document.visibilityState !== 'visible') return
      try {
        wakeLock = await navigator.wakeLock.request('screen')
      } catch {
        // Reintenta al cambiar visibilidad
      }
    }
    acquireWakeLock()
    const onVisChange = () => {
      if (document.visibilityState === 'visible') acquireWakeLock()
    }
    document.addEventListener('visibilitychange', onVisChange)
    return () => {
      document.removeEventListener('visibilitychange', onVisChange)
      wakeLock?.release?.().catch(() => {})
    }
  }, [])

  function toggleFullscreen() {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {})
    } else {
      document.exitFullscreen?.().catch(() => {})
    }
  }

  useEffect(() => {
    const onResize = () => setViewport({ vw: window.innerWidth, vh: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    if (!menuOpen) {
      controlsHoverRef.current = false
    }
  }, [menuOpen])

  // Mostrar botón flotante discreto únicamente cuando se mueve físicamente el mouse
  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onFsChange)

    let hideTimer = null
    let lastRevealAt = 0
    let lastMouseX = null
    let lastMouseY = null

    const scheduleHide = () => {
      if (hideTimer) clearTimeout(hideTimer)
      hideTimer = setTimeout(() => {
        if (controlsHoverRef.current) {
          scheduleHide()
          return
        }
        setControlsVisible(false)
      }, CONTROLS_HIDE_DELAY_MS)
    }

    const onMouseMove = e => {
      if (uiModalOpenRef.current) return
      if (lastMouseX === null || lastMouseY === null) {
        lastMouseX = e.clientX
        lastMouseY = e.clientY
        return
      }
      const dx = e.clientX - lastMouseX
      const dy = e.clientY - lastMouseY
      // Ignorar eventos mousemove sintéticos del navegador cuando el cursor está quieto
      if (dx * dx + dy * dy < 9) return
      lastMouseX = e.clientX
      lastMouseY = e.clientY

      const now = performance.now()
      if (controlsVisibleRef.current && now - lastRevealAt < 350) return
      lastRevealAt = now
      if (!controlsVisibleRef.current) setControlsVisible(true)
      scheduleHide()
    }

    const onKeyDown = e => {
      const tag = e.target?.tagName
      const isTyping =
        tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable
      if (!isTyping && (e.key === 'f' || e.key === 'F')) {
        toggleFullscreen()
      }
      if (e.key === 'Escape') {
        setMenuOpen(false)
        setOperatorOpen(false)
        if (!exportBusy) setShareModalOpen(false)
      }
    }

    window.addEventListener('mousemove', onMouseMove, { passive: true })
    window.addEventListener('keydown', onKeyDown)

    return () => {
      if (hideTimer) clearTimeout(hideTimer)
      document.removeEventListener('fullscreenchange', onFsChange)
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [exportBusy])

  // Inicialización de modelos locales (solo en ventana de cabina)
  useEffect(() => {
    if (isStageOnlyWindow) return undefined

    let disposed = false
    async function bootVision() {
      try {
        const engine = await createLocalVisionEngine(msg => {
          if (!disposed) setModelStatus(msg)
        })
        if (disposed) {
          engine.destroy()
          return
        }
        engineRef.current = engine
        setRmbgAvailable(engine.rmbgReady)
        setVisionReady(true)
        setModelStatus(
          engine.rmbgReady
            ? engine.backendName === 'webgpu-fp16'
              ? 'IA GPU (WebGPU FP16) activa: recorte de alta precisión en paralelo. 100% local.'
              : 'IA local en segundo plano activa (Gesto "V" + Recorte con carteles). 100% local.'
            : 'Visión local lista (Gesto "V" + Recorte de silueta). 100% local.'
        )
      } catch (err) {
        if (!disposed) {
          setModelStatus(`Error al cargar modelos locales: ${err.message}`)
        }
      }
    }

    bootVision()
    return () => {
      disposed = true
      streamRef.current?.getTracks().forEach(t => t.stop())
      engineRef.current?.destroy()
      engineRef.current = null
    }
  }, [isStageOnlyWindow])

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return
    const all = await navigator.mediaDevices.enumerateDevices()
    const cams = all.filter(d => d.kind === 'videoinput')
    setDevices(cams)
    setDeviceId(prev => prev || cams[0]?.deviceId || '')
  }, [])

  const applyTrackAutoFocus = useCallback(async (track, pulseSingleShot = false) => {
    if (!track?.getCapabilities || !track?.applyConstraints) return
    try {
      const caps = track.getCapabilities() || {}
      const modes = Array.isArray(caps.focusMode) ? caps.focusMode : []
      const expModes = Array.isArray(caps.exposureMode) ? caps.exposureMode : []
      const wbModes = Array.isArray(caps.whiteBalanceMode) ? caps.whiteBalanceMode : []

      // Si soporta single-shot + continuous, un pulso breve fuerza al motor UVC a re-enfocar al sujeto actual
      if (pulseSingleShot && modes.includes('single-shot')) {
        await track.applyConstraints({ advanced: [{ focusMode: 'single-shot' }] }).catch(() => {})
        await wait(180)
      }

      const adv = {}
      if (modes.includes('continuous')) adv.focusMode = 'continuous'
      else if (modes.includes('single-shot')) adv.focusMode = 'single-shot'

      if (expModes.includes('continuous')) adv.exposureMode = 'continuous'
      if (wbModes.includes('continuous')) adv.whiteBalanceMode = 'continuous'

      if (Object.keys(adv).length > 0) {
        await track.applyConstraints({ advanced: [adv] }).catch(() => {})
      }

      const st = track.getSettings?.() || {}
      setCameraFocusInfo({
        modes,
        activeMode: st.focusMode || (modes.includes('continuous') ? 'continuous' : 'fixed'),
        distanceRange: caps.focusDistance
          ? {
              min: caps.focusDistance.min ?? 0,
              max: caps.focusDistance.max ?? 100,
              step: caps.focusDistance.step || 1
            }
          : null,
        manualDistance: st.focusDistance ?? caps.focusDistance?.min ?? 0,
        resolution: st.width && st.height ? `${st.width}×${st.height}` : ''
      })
    } catch (err) {
      console.warn('No se pudieron aplicar controles UVC de enfoque:', err)
    }
  }, [])

  const handleManualFocusDistance = useCallback(async nextDist => {
    const track = streamRef.current?.getVideoTracks?.()[0]
    if (!track?.applyConstraints) return
    setCameraFocusInfo(prev => ({ ...prev, activeMode: 'manual', manualDistance: nextDist }))
    try {
      await track.applyConstraints({
        advanced: [{ focusMode: 'manual', focusDistance: nextDist }]
      })
    } catch (err) {
      console.warn('No se pudo ajustar foco manual:', err)
    }
  }, [])

  const startCamera = useCallback(
    async (explicitDeviceId = deviceId) => {
      try {
        streamRef.current?.getTracks().forEach(t => t.stop())
        const constraints = {
          video: {
            deviceId: explicitDeviceId ? { exact: explicitDeviceId } : undefined,
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            frameRate: { ideal: 30 },
            facingMode: 'user'
          },
          audio: false
        }
        const nextStream = await navigator.mediaDevices.getUserMedia(constraints)
        streamRef.current = nextStream

        const track = nextStream.getVideoTracks()[0]
        if (track) {
          track.addEventListener('ended', () => {
            setCameraActive(false)
            setTimeout(() => startCamera(''), 1000)
          })
          // Activar enfoque automático continuo (UVC) apenas abre la lente
          applyTrackAutoFocus(track, true)
        }

        if (videoRef.current) {
          videoRef.current.srcObject = nextStream
          await videoRef.current.play()
        }
        motionPrevFrameRef.current = null
        setCameraActive(true)
        await refreshDevices()
        setStatus('¡Cámara HD lista con enfoque automático! Acercate y hacé la "V".')
      } catch (err) {
        setCameraActive(false)
        setStatus(`Permiso o cámara pendiente: ${err.message}`)
      }
    },
    [deviceId, refreshDevices, applyTrackAutoFocus]
  )

  useEffect(() => {
    if (isStageOnlyWindow) return undefined
    if (!cameraActive) {
      startCamera('')
    }
    const onDeviceChange = () => {
      refreshDevices()
      if (!cameraActiveRef.current) startCamera('')
    }
    navigator.mediaDevices?.addEventListener?.('devicechange', onDeviceChange)
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', onDeviceChange)
  }, [isStageOnlyWindow])

  useEffect(() => {
    if (screenLayout === 'split') {
      setBoothPhase('idle')
    }
  }, [screenLayout])

  const beginSequence = useCallback(
    async (origin = 'manual', target = 'dancer') => {
      const cfg = settingsRef.current
      if (!cfg.consentAccepted) {
        setStatus('Activá el consentimiento en Ajustes antes de capturar.')
        setOperatorOpen(true)
        return
      }
      if (capturingRef.current || !engineRef.current || !videoRef.current?.videoWidth) {
        return
      }

      capturingRef.current = true
      setIsCapturing(true)
      setGestureDetected(false)
      setHoldProgress(0)
      if (screenLayoutRef.current === 'split' && target === 'dancer') {
        setBoothPhase('active')
      }

      setStatus(
        target === 'protagonists'
          ? '¡Capturando a los Protagonistas para el Balcón Tropical!'
          : origin === 'gesto'
            ? '¡Gesto en "V" detectado! Preparate para tus 3 poses…'
            : '¡Cámara lista! Preparate para tus 3 poses…'
      )

      try {
        // Recorte en paralelo: apenas se dispara cada foto, el Web Worker la recorta en GPU
        // mientras corre la cuenta regresiva de la siguiente pose.
        const cutoutPromises = []
        for (let i = 0; i < SHOTS; i++) {
          for (let count = 3; count >= 1; count--) {
            setCountdownInfo({
              step: i + 1,
              total: SHOTS,
              number: count,
              label:
                i === 0
                  ? '¡Primera pose!'
                  : i === 1
                    ? '¡Cambiá de pose!'
                    : '¡Última pose bien arriba!',
              flash: false
            })
            await wait(620)
          }

          setCountdownInfo({
            step: i + 1,
            total: SHOTS,
            number: '¡FOTO!',
            label: i < SHOTS - 1 ? '¡Preparate para la siguiente!' : '¡Entrando a la playa!',
            flash: true
          })

          cutoutPromises.push(
            engineRef.current.startCutoutJob(videoRef.current, {
              mode: cfg.cutoutMode,
              threshold: cfg.cutThreshold ?? 0.48,
              mirrorOutput: cfg.mirrorOutput
            })
          )

          await wait(160)
          if (i < SHOTS - 1) {
            await wait(POSE_PAUSE_MS)
          }
        }

        setCountdownInfo({
          step: SHOTS,
          total: SHOTS,
          number: '✨',
          label: '¡Sumándote al baile!',
          flash: false
        })
        const blobs = await Promise.all(cutoutPromises)

        revokeUrls(previewUrlsRef.current)
        const previewUrls = blobs.map(b => URL.createObjectURL(b))
        previewUrlsRef.current = previewUrls
        setLastPreviewUrls(previewUrls)

        if (target === 'protagonists') {
          revokeUrls(protagonistUrlsRef.current)
          const protUrls = blobs.map(b => URL.createObjectURL(b))
          protagonistUrlsRef.current = protUrls
          setProtagonistsUrls(protUrls)
          setCelebratePulse(Date.now())
          setStatus('¡Protagonistas saludando desde el Balcón Tropical!')
          saveProtagonistsFrames(blobs).catch(err =>
            console.warn('Error guardando balcón en DB:', err)
          )
        } else {
          const newId = crypto.randomUUID()
          const createdAt = new Date().toISOString()
          const liveUrls = blobs.map(b => URL.createObjectURL(b))
          captureUrlCacheRef.current.set(newId, liveUrls)

          // Mostrar al personaje EN EL ACTO en pantalla sin esperar la escritura en IndexedDB
          setCaptures(prev => [...prev, { id: newId, createdAt, urls: liveUrls }].slice(-24))
          setHighlightedId(newId)
          setCelebratePulse(Date.now())
          setStatus('¡Listo! Ya estás bailando en la playa frente al balcón.')

          // Cerrar la ventana de cámara de inmediato en modo 1 pantalla para ver la entrada
          if (screenLayoutRef.current === 'split') {
            setCountdownInfo(null)
            motionCooldownUntilRef.current = performance.now() + MOTION_REOPEN_COOLDOWN_MS
            motionPrevFrameRef.current = null
            setBoothPhase('idle')
          }

          saveCaptureRecord({
            id: newId,
            createdAt,
            frames: blobs
          }).catch(err => console.warn('Error guardando captura en DB:', err))
        }
      } catch (err) {
        setStatus(`No se pudo completar la captura: ${err.message}`)
      } finally {
        setCountdownInfo(null)
        setIsCapturing(false)
        if (screenLayoutRef.current === 'split' && target === 'dancer') {
          motionCooldownUntilRef.current = performance.now() + MOTION_REOPEN_COOLDOWN_MS
          motionPrevFrameRef.current = null
          setBoothPhase('idle')
        }
        await wait(1200)
        capturingRef.current = false
      }
    },
    [refreshFromStorage]
  )

  const triggerRef = useRef(beginSequence)
  triggerRef.current = beginSequence

  // Sensor de movimiento (pausado automáticamente mientras Ajustes o Guardar/Compartir están abiertos)
  useEffect(() => {
    if (isStageOnlyWindow) return undefined

    if (!motionCanvasRef.current) {
      const c = document.createElement('canvas')
      c.width = 64
      c.height = 40
      motionCanvasRef.current = c
    }

    const ctx = motionCanvasRef.current.getContext('2d', { willReadFrequently: true })

    const timer = setInterval(() => {
      if (
        uiModalOpenRef.current ||
        !cameraActiveRef.current ||
        capturingRef.current ||
        !videoRef.current ||
        videoRef.current.readyState < 2
      ) {
        return
      }

      const now = performance.now()
      const w = 64
      const h = 40
      ctx.drawImage(videoRef.current, 0, 0, w, h)
      const curr = ctx.getImageData(0, 0, w, h).data
      const prev = motionPrevFrameRef.current

      if (prev) {
        let changedPixels = 0
        let sumX = 0
        let sumY = 0
        const pixels = w * h

        for (let i = 0; i < curr.length; i += 4) {
          const l1 = curr[i] * 0.299 + curr[i + 1] * 0.587 + curr[i + 2] * 0.114
          const l2 = prev[i] * 0.299 + prev[i + 1] * 0.587 + prev[i + 2] * 0.114
          if (Math.abs(l1 - l2) > 18) {
            changedPixels++
            const pIdx = i >> 2
            sumX += pIdx % w
            sumY += Math.floor(pIdx / w)
          }
        }
        const changedRatio = changedPixels / pixels

        if (changedPixels > 12) {
          const normX = 1 - (sumX / changedPixels / w) * 2
          const normY = (sumY / changedPixels / h) * 2 - 1
          parallaxInputRef.current.x = normX
          parallaxInputRef.current.y = normY
        } else {
          parallaxInputRef.current.x *= 0.92
          parallaxInputRef.current.y *= 0.92
        }

        if (screenLayoutRef.current === 'split') {
          const sens = settingsRef.current.motionSensitivity ?? 55
          const ratioThreshold = 0.175 - (sens / 100) * 0.165

          if (changedRatio >= ratioThreshold && now >= motionCooldownUntilRef.current) {
            lastMotionAtRef.current = now
            if (boothPhaseRef.current === 'idle') {
              setBoothPhase('instruct')
              // Re-enfocar automáticamente al detectar que alguien se paró frente a la cámara
              const activeTrack = streamRef.current?.getVideoTracks?.()[0]
              if (activeTrack) applyTrackAutoFocus(activeTrack, true)
            }
          } else if (
            boothPhaseRef.current === 'instruct' &&
            !interactingWindowRef.current &&
            now - lastMotionAtRef.current > INSTRUCT_IDLE_TIMEOUT_MS
          ) {
            setBoothPhase('idle')
          }
        }
      }

      motionPrevFrameRef.current = new Uint8ClampedArray(curr)
    }, 160)

    return () => clearInterval(timer)
  }, [isStageOnlyWindow])

  // Detector del gesto en "V" (pausado mientras Ajustes o Guardar/Compartir están abiertos)
  useEffect(() => {
    if (isStageOnlyWindow) return undefined

    let rafId = 0
    let lastCheckMs = 0
    let holdStartMs = null
    let armed = true
    let prevDetected = false

    const tick = now => {
      const shouldListen =
        !uiModalOpenRef.current &&
        (screenLayoutRef.current === 'booth' ||
          boothPhaseRef.current === 'instruct' ||
          boothPhaseRef.current === 'idle')

      if (
        shouldListen &&
        cameraActiveRef.current &&
        engineRef.current &&
        videoRef.current?.readyState >= 2 &&
        !capturingRef.current &&
        now - lastCheckMs >= 75
      ) {
        lastCheckMs = now
        const { detected } = engineRef.current.detectVictory(videoRef.current, now)

        if (detected !== prevDetected) {
          prevDetected = detected
          setGestureDetected(detected)
        }

        if (!detected) {
          holdStartMs = null
          armed = true
          setHoldProgress(p => (p === 0 ? 0 : 0))
        } else if (armed && settingsRef.current.consentAccepted) {
          lastMotionAtRef.current = now
          if (holdStartMs === null) holdStartMs = now
          const progress = Math.min(1, (now - holdStartMs) / GESTURE_HOLD_MS)
          setHoldProgress(progress)
          if (progress >= 1) {
            armed = false
            holdStartMs = null
            setHoldProgress(0)
            triggerRef.current('gesto', 'dancer')
          }
        }
      } else if (!shouldListen && prevDetected) {
        prevDetected = false
        holdStartMs = null
        setGestureDetected(false)
        setHoldProgress(0)
      }
      rafId = requestAnimationFrame(tick)
    }

    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [isStageOnlyWindow])

  function triggerCelebrationFlyby() {
    setCelebratePulse(Date.now())
    broadcastChange('celebrate-flyby')
    setMenuOpen(false)
  }

  function openExternalStageWindow() {
    const url = `${window.location.origin}${window.location.pathname}?view=stage`
    window.open(url, 'bodas-oro-stage', 'popup,width=1280,height=800')
    setScreenLayout('booth')
    setMenuOpen(false)
    setStatus('Ventana Escenario abierta: arrastrala al proyector/TV y tocá "Pantalla Completa".')
  }

  async function handleProtagonistUpload(event) {
    const files = Array.from(event.target.files || []).slice(0, 4)
    if (!files.length) return
    await saveProtagonistsFrames(files)
    await refreshFromStorage(null, { reloadSettings: false, reloadProtagonists: true })
    setCelebratePulse(Date.now())
    setStatus('Fotos de los Protagonistas cargadas en el Balcón Tropical.')
    event.target.value = ''
  }

  async function handleClearProtagonists() {
    await saveProtagonistsFrames(null)
    await refreshFromStorage(null, { reloadSettings: false, reloadProtagonists: true })
  }

  async function handleDeleteCapture(id) {
    await deleteCaptureRecord(id)
    await refreshFromStorage(null, { reloadSettings: false, reloadProtagonists: false })
  }

  async function handleClearAll() {
    if (!window.confirm('¿Vaciar todos los invitados del escenario?')) return
    await clearAllCaptures()
    revokeUrls(previewUrlsRef.current)
    previewUrlsRef.current = []
    setLastPreviewUrls([])
    await refreshFromStorage(null, { reloadSettings: false, reloadProtagonists: false })
  }

  // ============================================================================
  // ACCIONES DE GUARDAR Y COMPARTIR ESCENARIO CON TODAS LAS TOMAS
  // ============================================================================
  async function ensureStageMountedForCapture() {
    if (stageRef.current) return stageRef.current
    setScreenLayout('split')
    for (let i = 0; i < 25; i++) {
      await wait(80)
      if (stageRef.current) {
        await wait(250)
        return stageRef.current
      }
    }
    throw new Error('No se encontró el lienzo del escenario para capturar.')
  }

  function finishExport(blob, filename, label) {
    triggerDownload(blob, filename)
    const testFile = new File([blob], filename, { type: blob.type || 'application/octet-stream' })
    setLastExported({
      blob,
      filename,
      label,
      canShare: canNativeShareFiles(testFile)
    })
    setExportStatus(`¡Listo! Se descargó "${filename}".`)
  }

  async function handleExportVideo() {
    if (exportBusy) return
    setExportBusy(true)
    setLastExported(null)
    try {
      // Asegurar que los últimos textos editados estén persistidos
      await saveSettingsSnapshot(settingsRef.current).catch(() => {})
      const stage = await ensureStageMountedForCapture()
      setExportStatus('Iniciando grabación de 8 segundos del escenario con todas las tomas…')
      const { blob, extension } = await stage.recordStageVideoBlob({
        durationMs: 8000,
        onProgress: msg => setExportStatus(msg)
      })
      finishExport(blob, `bodas-de-oro-escenario-${timestampSlug()}.${extension}`, 'Video del Escenario')
    } catch (err) {
      setExportStatus(`No se pudo grabar el video: ${err.message}`)
    } finally {
      setExportBusy(false)
    }
  }

  async function handleExportPoster() {
    if (exportBusy) return
    setExportBusy(true)
    setLastExported(null)
    try {
      setExportStatus('Capturando postal HD del escenario…')
      const stage = await ensureStageMountedForCapture()
      const blob = await stage.capturePosterBlob()
      finishExport(blob, `bodas-de-oro-postal-${timestampSlug()}.png`, 'Postal PNG')
    } catch (err) {
      setExportStatus(`No se pudo capturar la postal: ${err.message}`)
    } finally {
      setExportBusy(false)
    }
  }

  async function handleExportInteractiveHtml() {
    if (exportBusy) return
    setExportBusy(true)
    setLastExported(null)
    try {
      await saveSettingsSnapshot(settingsRef.current).catch(() => {})
      const blob = await buildStandaloneInteractiveHtmlBlob(msg => setExportStatus(msg))
      finishExport(
        blob,
        `bodas-de-oro-interactivo-${timestampSlug()}.html`,
        'Escenario Interactivo HTML'
      )
    } catch (err) {
      setExportStatus(`No se pudo generar el escenario interactivo: ${err.message}`)
    } finally {
      setExportBusy(false)
    }
  }

  async function handleExportBackupJson() {
    if (exportBusy) return
    setExportBusy(true)
    setLastExported(null)
    try {
      await saveSettingsSnapshot(settingsRef.current).catch(() => {})
      const blob = await buildBackupJsonBlob(msg => setExportStatus(msg))
      finishExport(
        blob,
        `bodas-de-oro-respaldo-${timestampSlug()}.bodas.json`,
        'Respaldo Completo JSON'
      )
    } catch (err) {
      setExportStatus(`No se pudo exportar el respaldo: ${err.message}`)
    } finally {
      setExportBusy(false)
    }
  }

  async function handleImportBackupJson(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || exportBusy) return
    setExportBusy(true)
    setLastExported(null)
    try {
      const count = await restoreBackupJsonFile(file, msg => setExportStatus(msg))
      await refreshFromStorage(null, { reloadSettings: true, reloadProtagonists: true })
      setExportStatus(`¡Respaldo restaurado con éxito (${count} secuencias cargadas)!`)
    } catch (err) {
      setExportStatus(`Error al restaurar respaldo: ${err.message}`)
    } finally {
      setExportBusy(false)
    }
  }

  const showFloatingButton = (controlsVisible || menuOpen) && !operatorOpen && !shareModalOpen

  const renderFloatingControls = () => (
    <div
      className={`floating-controls-wrap ${showFloatingButton ? 'visible' : ''}`}
      onMouseEnter={() => {
        controlsHoverRef.current = true
      }}
      onMouseLeave={() => {
        controlsHoverRef.current = false
      }}
    >
      <button
        type="button"
        className="discrete-options-btn"
        onClick={() => setMenuOpen(v => !v)}
        aria-expanded={menuOpen}
      >
        ⚙ Opciones
      </button>

      {menuOpen && (
        <div className="floating-menu" role="menu">
          <button
            type="button"
            onClick={() => {
              toggleFullscreen()
              setMenuOpen(false)
            }}
          >
            {isFullscreen ? 'Salir de Pantalla Completa (F)' : 'Pantalla Completa (F)'}
          </button>

          <button
            type="button"
            onClick={() => {
              setShareModalOpen(true)
              setMenuOpen(false)
            }}
          >
            💾 Guardar y Compartir Escenario…
          </button>

          <button type="button" onClick={triggerCelebrationFlyby}>
            ✈ Pasar Avioneta y Saludo del Balcón
          </button>

          {!isStageOnlyWindow && (
            <>
              {screenLayout === 'split' && (
                <button
                  type="button"
                  onClick={() => {
                    lastMotionAtRef.current = performance.now() + 15000
                    setBoothPhase('instruct')
                    setMenuOpen(false)
                  }}
                >
                  📷 Abrir Ventana de Cámara
                </button>
              )}
              <button
                type="button"
                className={screenLayout === 'split' ? 'active-item' : ''}
                onClick={() => {
                  setScreenLayout('split')
                  setMenuOpen(false)
                }}
              >
                Modo 1 Pantalla (Todo en uno)
              </button>
              <button
                type="button"
                className={screenLayout === 'booth' ? 'active-item' : ''}
                onClick={() => {
                  setScreenLayout('booth')
                  setMenuOpen(false)
                }}
              >
                Modo 2 Pantallas (Solo Cabina aquí)
              </button>
              <button type="button" onClick={openExternalStageWindow}>
                Abrir Escenario en TV / Proyector ↗
              </button>
              <button
                type="button"
                onClick={() => {
                  setOperatorOpen(v => !v)
                  setMenuOpen(false)
                }}
              >
                {operatorOpen ? 'Cerrar Ajustes y Galería' : 'Ajustes, Sensibilidad y Balcón…'}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )

  const renderShareModal = () =>
    shareModalOpen && (
      <div
        className="operator-backdrop"
        onMouseDown={e => {
          if (e.target === e.currentTarget && !exportBusy) setShareModalOpen(false)
        }}
      >
        <section
          className="share-modal"
          aria-label="Guardar y compartir escenario con todas las tomas"
        >
          <div className="operator-drawer-head">
            <h2>Guardar y Compartir Escenario ({captures.length} secuencias)</h2>
            <button
              type="button"
              className="close-drawer-btn"
              disabled={exportBusy}
              onClick={() => setShareModalOpen(false)}
            >
              Cerrar ✕
            </button>
          </div>

          <p className="share-lead">
            Elegí cómo querés guardar o compartir el recuerdo de la fiesta con la escenografía y todas
            las tomas bailando:
          </p>

          <div className="share-cards-grid">
            <div className="op-card">
              <h3>🎬 Video Animado (8 seg)</h3>
              <p className="op-note">
                Graba un clip en vivo (MP4 / WebM) con todos los invitados bailando, el sol en
                movimiento, la pareja en el balcón y la avioneta pasando con el cartel. Ideal para
                WhatsApp, Instagram o AirDrop.
              </p>
              <button
                type="button"
                className="gold-btn"
                disabled={exportBusy}
                onClick={handleExportVideo}
              >
                Grabar Video del Escenario
              </button>
            </div>

            <div className="op-card">
              <h3>✨ Escenario Interactivo (.html)</h3>
              <p className="op-note">
                Guarda <strong>un único archivo autocontenido</strong> con el escenario Parallax en
                movimiento + galería con las 3 poses de cada invitado. Se abre con doble clic en
                cualquier compu o celular sin internet.
              </p>
              <button
                type="button"
                className="gold-btn"
                disabled={exportBusy}
                onClick={handleExportInteractiveHtml}
              >
                Guardar Escenario Interactivo
              </button>
            </div>

            <div className="op-card">
              <h3>🖼 Postal Fotográfica (PNG)</h3>
              <p className="op-note">
                Descarga una imagen fija en alta definición del diorama completo con todos los
                personajes presentes en la playa.
              </p>
              <button type="button" disabled={exportBusy} onClick={handleExportPoster}>
                Guardar Postal PNG
              </button>
            </div>

            <div className="op-card">
              <h3>📦 Copia de Seguridad (.json)</h3>
              <p className="op-note">
                Guarda todas las tomas originales, fotos del balcón y parámetros para restaurar o
                continuar la fiesta en otro navegador o MacBook.
              </p>
              <div className="btn-row">
                <button type="button" disabled={exportBusy} onClick={handleExportBackupJson}>
                  Guardar Respaldo
                </button>
                <label className="file-btn">
                  Cargar Respaldo…
                  <input
                    type="file"
                    accept=".json,application/json"
                    disabled={exportBusy}
                    onChange={handleImportBackupJson}
                  />
                </label>
              </div>
            </div>
          </div>

          {(exportStatus || lastExported) && (
            <div className="share-result-bar">
              <span>{exportStatus}</span>
              {lastExported && (
                <div className="btn-row">
                  <button
                    type="button"
                    onClick={() => triggerDownload(lastExported.blob, lastExported.filename)}
                  >
                    ⬇ Descargar de nuevo
                  </button>
                  {lastExported.canShare && (
                    <button
                      type="button"
                      className="gold-btn"
                      onClick={() =>
                        nativeShareFile(
                          lastExported.blob,
                          lastExported.filename,
                          lastExported.label
                        ).catch(() => {})
                      }
                    >
                      📤 Compartir (AirDrop / Apps)
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    )

  // ============================================================================
  // MODO VENTANA EXCLUSIVA ESCENARIO (?view=stage para TV / Proyector)
  // ============================================================================
  if (isStageOnlyWindow) {
    return (
      <div className="stage-only-screen">
        <StageScene
          ref={stageRef}
          captures={captures}
          protagonistsUrls={protagonistsUrls}
          bannerTitle={settings.bannerTitle}
          protagonistNames={settings.protagonistNames}
          dancerSize={settings.dancerSize ?? 1}
          autoShrinkCrowd={settings.autoShrinkCrowd ?? true}
          highlightedId={highlightedId}
          celebratePulse={celebratePulse}
          parallaxInputRef={parallaxInputRef}
          onStageError={err => console.error(err)}
        />
        {captures.length === 0 && (
          <div className="stage-waiting-pill">
            Hacé la <strong>&ldquo;V&rdquo;</strong> en la cabina para salir bailando en la playa
          </div>
        )}
        {renderFloatingControls()}
        {renderShareModal()}
      </div>
    )
  }

  // ============================================================================
  // PANEL DE AJUSTES DEL OPERADOR
  // ============================================================================
  const renderOperatorDrawer = () =>
    operatorOpen && (
      <div
        className="operator-backdrop"
        onMouseDown={e => {
          if (e.target === e.currentTarget) setOperatorOpen(false)
        }}
      >
        <section
          className="operator-drawer"
          aria-label="Panel de configuración del operador"
        >
          <div className="operator-drawer-head">
            <h2>Ajustes de la Playa, Avioneta y Balcón</h2>
            <div className="btn-row">
              <button
                type="button"
                className="share-head-btn"
                onClick={() => {
                  setOperatorOpen(false)
                  setShareModalOpen(true)
                }}
              >
                💾 Guardar y Compartir Escenario
              </button>
              <button
                type="button"
                className="close-drawer-btn"
                onClick={() => setOperatorOpen(false)}
              >
                Cerrar ✕
              </button>
            </div>
          </div>

          <div className="operator-grid">
            <div className="op-card">
              <h3>1. Cámara y Sensor de Movimiento</h3>
              <label className="field">
                <span>Cámara activa</span>
                <select
                  value={deviceId}
                  onChange={e => {
                    const nextId = e.target.value
                    setDeviceId(nextId)
                    startCamera(nextId)
                  }}
                >
                  {devices.length === 0 && <option value="">Seleccionar cámara…</option>}
                  {devices.map((d, i) => (
                    <option key={d.deviceId || i} value={d.deviceId}>
                      {d.label || `Cámara ${i + 1}`}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field">
                <span>
                  Sensibilidad de movimiento (modo 1 pantalla): {settings.motionSensitivity ?? 55}%
                </span>
                <input
                  type="range"
                  min="10"
                  max="95"
                  step="5"
                  value={settings.motionSensitivity ?? 55}
                  onChange={e => updateSetting({ motionSensitivity: Number(e.target.value) })}
                />
              </label>

              <div className="btn-row">
                <button type="button" onClick={() => startCamera(deviceId)} disabled={!visionReady}>
                  Reiniciar / Activar cámara
                </button>
                <button
                  type="button"
                  className="gold-btn"
                  disabled={!cameraActive}
                  onClick={() => {
                    const track = streamRef.current?.getVideoTracks?.()[0]
                    if (track) applyTrackAutoFocus(track, true)
                  }}
                >
                  🎯 Re-enfocar automático
                </button>
              </div>

              {cameraFocusInfo.distanceRange && cameraFocusInfo.modes.includes('manual') && (
                <label className="field">
                  <span>
                    Enfoque de lente ({cameraFocusInfo.activeMode === 'manual' ? 'Manual' : 'Automático'})
                  </span>
                  <input
                    type="range"
                    min={cameraFocusInfo.distanceRange.min}
                    max={cameraFocusInfo.distanceRange.max}
                    step={cameraFocusInfo.distanceRange.step}
                    value={cameraFocusInfo.manualDistance}
                    onChange={e => handleManualFocusDistance(Number(e.target.value))}
                  />
                </label>
              )}

              <p className="op-note">
                {cameraFocusInfo.resolution ? `Resolución activa: ${cameraFocusInfo.resolution}. ` : ''}
                {cameraFocusInfo.modes.includes('continuous')
                  ? 'Autoenfoque continuo de hardware activado.'
                  : 'Si usás la cámara de la Mac y se ve desenfocada, verificá en el ícono verde de video (barra superior de macOS) que "Modo Retrato" esté desactivado.'}
              </p>

              <label className="check-row">
                <input
                  type="checkbox"
                  checked={Boolean(settings.consentAccepted)}
                  onChange={e => updateSetting({ consentAccepted: e.target.checked })}
                />
                <span>Consentimiento activo (las fotos quedan solo en esta MacBook).</span>
              </label>
              <p className="op-note">{modelStatus}</p>
            </div>

            <div className="op-card">
              <h3>2. Carteles, Cotillón y Tamaño</h3>
              <label className="field">
                <span>Motor de recorte</span>
                <select
                  value={settings.cutoutMode}
                  onChange={e => updateSetting({ cutoutMode: e.target.value })}
                >
                  <option value="rmbg" disabled={!rmbgAvailable}>
                    IA con Carteles, Sombreros y Cotillón (RMBG-1.4 Local)
                  </option>
                  <option value="mediapipe">Rápido solo silueta humana (MediaPipe)</option>
                </select>
              </label>

              <label className="field">
                <span>Ajuste de borde: {Math.round((settings.cutThreshold ?? 0.45) * 100)}%</span>
                <input
                  type="range"
                  min="0.2"
                  max="0.8"
                  step="0.05"
                  value={settings.cutThreshold ?? 0.45}
                  onChange={e => updateSetting({ cutThreshold: Number(e.target.value) })}
                />
              </label>

              <label className="check-row">
                <input
                  type="checkbox"
                  checked={Boolean(settings.mirrorOutput)}
                  onChange={e => updateSetting({ mirrorOutput: e.target.checked })}
                />
                <span>
                  Espejar foto final (dejalo <strong>desactivado</strong> si usan carteles con texto).
                </span>
              </label>

              <label className="field">
                <span>
                  Tamaño de las personas en escena: {Math.round((settings.dancerSize ?? 1) * 100)}%
                </span>
                <input
                  type="range"
                  min="0.5"
                  max="1.8"
                  step="0.05"
                  value={settings.dancerSize ?? 1}
                  onChange={e => updateSetting({ dancerSize: Number(e.target.value) })}
                />
              </label>

              <label className="check-row">
                <input
                  type="checkbox"
                  checked={settings.autoShrinkCrowd ?? true}
                  onChange={e => updateSetting({ autoShrinkCrowd: e.target.checked })}
                />
                <span>
                  Empezar grandes y achicar gradualmente a medida que se llena la pantalla.
                </span>
              </label>
            </div>

            <div className="op-card">
              <h3>3. Protagonistas (Balcón y Avioneta)</h3>
              <label className="field">
                <span>Cartel de la avioneta</span>
                <input
                  type="text"
                  value={settings.bannerTitle ?? ''}
                  onChange={e => updateSetting({ bannerTitle: e.target.value })}
                  placeholder="50 años de lealtad"
                />
              </label>
              <label className="field">
                <span>Cartel de papel del Balcón (nombres)</span>
                <input
                  type="text"
                  value={settings.protagonistNames ?? ''}
                  onChange={e => updateSetting({ protagonistNames: e.target.value })}
                  placeholder="Bodas de Oro · 50 Años"
                />
              </label>
              <p className="op-note">
                Podés capturarlos en vivo o subir de 1 a 4 fotos PNG (por ej. foto de jóvenes + actual
                para que alternen en el balcón).
              </p>
              <div className="btn-row">
                <button
                  type="button"
                  className="gold-btn"
                  disabled={!cameraActive || isCapturing}
                  onClick={() => {
                    setOperatorOpen(false)
                    beginSequence('manual', 'protagonists')
                  }}
                >
                  Capturar al Balcón
                </button>
                <label className="file-btn">
                  Subir Fotos
                  <input type="file" accept="image/*" multiple onChange={handleProtagonistUpload} />
                </label>
                {protagonistsUrls.length > 0 && (
                  <button type="button" className="danger-btn" onClick={handleClearProtagonists}>
                    Restaurar retrato de Ana y Adolfo
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="gallery-admin">
            <div className="gallery-header">
              <strong>Invitados bailando en la playa ({captures.length}/24)</strong>
              {captures.length > 0 && (
                <button type="button" className="danger-btn" onClick={handleClearAll}>
                  Vaciar playa
                </button>
              )}
            </div>
            {captures.length === 0 ? (
              <p className="op-note">Todavía no hay personajes guardados en este navegador.</p>
            ) : (
              <div className="gallery-strip">
                {captures.map((item, idx) => (
                  <div className="gallery-thumb" key={item.id}>
                    <img src={item.urls[0]} alt={`Invitado ${idx + 1}`} />
                    <button
                      type="button"
                      title="Quitar del escenario"
                      onClick={() => handleDeleteCapture(item.id)}
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    )

  // ============================================================================
  // GEOMETRÍA MOVIBLE Y REDIMENSIONABLE DE LA VENTANA DE CÁMARA (MODO 1 PANTALLA)
  // ============================================================================
  const resolvedBoothBox = useMemo(() => {
    const { vw, vh } = viewport
    const minW = 260
    const maxW = Math.max(minW, Math.min(1220, vw - 20))
    const bw = settings.boothWindow
    const width = Math.round(
      Math.max(minW, Math.min(maxW, bw ? bw.widthRatio * vw : Math.min(740, vw * 0.84)))
    )
    const estH = Math.round(width * (9 / 16) + 16)
    const cx = bw ? bw.cxRatio * vw : vw / 2
    const cy = bw ? bw.cyRatio * vh : vh / 2
    const left = Math.round(Math.max(8, Math.min(vw - width - 8, cx - width / 2)))
    const top = Math.round(
      Math.max(8, Math.min(vh - Math.min(estH, vh - 16) - 8, cy - estH / 2))
    )
    return { left, top, width, estH }
  }, [viewport, settings.boothWindow])

  function startBoothDrag(e) {
    if (e.button !== 0 || e.target.closest('button')) return
    e.preventDefault()
    const { vw, vh } = viewport
    const origLeft = resolvedBoothBox.left
    const origTop = resolvedBoothBox.top
    const origW = resolvedBoothBox.width
    const origH = boothModalRef.current?.offsetHeight || resolvedBoothBox.estH
    const startX = e.clientX
    const startY = e.clientY

    interactingWindowRef.current = true
    boothModalRef.current?.classList.add('is-dragging')
    lastMotionAtRef.current = performance.now()

    const onMove = ev => {
      lastMotionAtRef.current = performance.now()
      const nextLeft = Math.max(8, Math.min(vw - origW - 8, origLeft + (ev.clientX - startX)))
      const nextTop = Math.max(
        8,
        Math.min(vh - Math.min(origH, vh - 16) - 8, origTop + (ev.clientY - startY))
      )
      updateSetting({
        boothWindow: {
          cxRatio: (nextLeft + origW / 2) / vw,
          cyRatio: (nextTop + origH / 2) / vh,
          widthRatio: origW / vw
        }
      })
    }

    const onUp = () => {
      interactingWindowRef.current = false
      boothModalRef.current?.classList.remove('is-dragging')
      lastMotionAtRef.current = performance.now()
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  function startBoothResize(e, dir) {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const { vw, vh } = viewport
    const minW = 260
    const maxW = Math.max(minW, Math.min(1220, vw - 20))
    const origLeft = resolvedBoothBox.left
    const origTop = resolvedBoothBox.top
    const origW = resolvedBoothBox.width
    const origH = boothModalRef.current?.offsetHeight || resolvedBoothBox.estH
    const origRight = origLeft + origW
    const origBottom = origTop + origH
    const startX = e.clientX
    const startY = e.clientY

    interactingWindowRef.current = true
    boothModalRef.current?.classList.add('is-dragging')
    lastMotionAtRef.current = performance.now()

    const onMove = ev => {
      lastMotionAtRef.current = performance.now()
      const dx = ev.clientX - startX
      const dy = ev.clientY - startY
      const hasH = dir.includes('e') || dir.includes('w')
      const hasV = dir.includes('s') || dir.includes('n')
      const dwH = dir.includes('e') ? dx : dir.includes('w') ? -dx : 0
      const dwV = (dir.includes('s') ? dy : dir.includes('n') ? -dy : 0) * (16 / 9)
      const deltaW = hasH && hasV ? (Math.abs(dwH) > Math.abs(dwV) ? dwH : dwV) : hasH ? dwH : dwV

      const nextW = Math.round(Math.max(minW, Math.min(maxW, origW + deltaW)))
      const nextH = Math.round(nextW * (9 / 16) + 16)

      let nextLeft = dir.includes('w') ? origRight - nextW : origLeft
      let nextTop = dir.includes('n') ? origBottom - nextH : origTop
      nextLeft = Math.max(8, Math.min(vw - nextW - 8, nextLeft))
      nextTop = Math.max(8, Math.min(vh - Math.min(nextH, vh - 16) - 8, nextTop))

      updateSetting({
        boothWindow: {
          cxRatio: (nextLeft + nextW / 2) / vw,
          cyRatio: (nextTop + nextH / 2) / vh,
          widthRatio: nextW / vw
        }
      })
    }

    const onUp = () => {
      interactingWindowRef.current = false
      boothModalRef.current?.classList.remove('is-dragging')
      lastMotionAtRef.current = performance.now()
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  // ============================================================================
  // MODO 1 PANTALLA (TODO EN UNO)
  // ============================================================================
  if (screenLayout === 'split') {
    const showModal = boothPhase === 'instruct' || boothPhase === 'active'

    return (
      <main className="all-in-one-screen">
        <StageScene
          ref={stageRef}
          captures={captures}
          protagonistsUrls={protagonistsUrls}
          bannerTitle={settings.bannerTitle}
          protagonistNames={settings.protagonistNames}
          dancerSize={settings.dancerSize ?? 1}
          autoShrinkCrowd={settings.autoShrinkCrowd ?? true}
          highlightedId={highlightedId}
          celebratePulse={celebratePulse}
          parallaxInputRef={parallaxInputRef}
          onStageError={err => setStatus(`Aviso de escenario: ${err.message}`)}
        />

        {boothPhase === 'idle' && (
          <div className="idle-legend-bar">
            <span>
              Acercate frente a la cámara y hacé la <strong>&ldquo;V&rdquo;</strong> para bailar en la playa
            </span>
            {!cameraActive && (
              <button
                type="button"
                className="legend-cam-btn"
                disabled={!visionReady}
                onClick={() => startCamera(deviceId)}
              >
                {visionReady ? 'Activar cámara' : 'Cargando IA…'}
              </button>
            )}
          </div>
        )}

        <div className={showModal ? 'floating-booth-backdrop' : 'floating-booth-hidden-host'}>
          <div
            ref={boothModalRef}
            className={showModal ? 'floating-booth-modal' : ''}
            style={
              showModal
                ? {
                    left: `${resolvedBoothBox.left}px`,
                    top: `${resolvedBoothBox.top}px`,
                    width: `${resolvedBoothBox.width}px`
                  }
                : undefined
            }
          >
            {showModal && (
              <>
                <div className="booth-window-hoverbar" onPointerDown={startBoothDrag}>
                  <span className="booth-drag-grip" aria-hidden="true">
                    ⠿
                  </span>
                  <div className="booth-window-btns">
                    {settings.boothWindow && (
                      <button
                        type="button"
                        className="win-icon-btn"
                        aria-label="Centrar"
                        onClick={() => updateSetting({ boothWindow: null })}
                      >
                        ↺
                      </button>
                    )}
                    {!isCapturing && (
                      <button
                        type="button"
                        className="win-icon-btn"
                        aria-label="Cerrar"
                        onClick={() => {
                          motionCooldownUntilRef.current = performance.now() + 3000
                          setBoothPhase('idle')
                        }}
                      >
                        ✕
                      </button>
                    )}
                  </div>
                </div>

                <div className="resize-handle edge-n" onPointerDown={e => startBoothResize(e, 'n')} />
                <div className="resize-handle edge-w" onPointerDown={e => startBoothResize(e, 'w')} />
                <div className="resize-handle edge-e" onPointerDown={e => startBoothResize(e, 'e')} />
                <div className="resize-handle edge-s" onPointerDown={e => startBoothResize(e, 's')} />
                <div className="resize-handle corner-nw" onPointerDown={e => startBoothResize(e, 'nw')} />
                <div className="resize-handle corner-ne" onPointerDown={e => startBoothResize(e, 'ne')} />
                <div className="resize-handle corner-sw" onPointerDown={e => startBoothResize(e, 'sw')} />
                <div className="resize-handle corner-se" onPointerDown={e => startBoothResize(e, 'se')} />
              </>
            )}
            <div
              className={
                showModal
                  ? `camera-frame modal-cam-frame ${gestureDetected ? 'v-detected' : ''}`
                  : 'camera-sensor-stealth'
              }
            >
              <video ref={videoRef} muted playsInline />

              {boothPhase === 'instruct' && (
                <div className="instruct-overlay">
                  <VictoryHandIllustration active={gestureDetected} progress={holdProgress} />
                  <div className="instruct-badge">¡TE VIMOS EN LA PLAYA!</div>
                  <h2>Hacé la &ldquo;V&rdquo; para sacar tu foto</h2>
                  <p className="instruct-desc">
                    Mostrá tu mano con el dedo <strong>índice y mayor en &ldquo;V&rdquo;</strong>{' '}
                    frente a la cámara para disparar <strong>3 poses</strong> con tu cartel o cotillón.
                  </p>

                  <div className={`gesture-pill ${gestureDetected ? 'on' : ''}`}>
                    <span className="dot-indicator" />
                    {gestureDetected
                      ? '¡V detectada! Iniciando cuenta regresiva…'
                      : 'Esperando tu mano en "V"…'}
                  </div>

                  <div className="instruct-actions">
                    <button
                      type="button"
                      className="manual-btn"
                      onClick={() => beginSequence('manual', 'dancer')}
                      disabled={!cameraActive || isCapturing}
                    >
                      O disparar manualmente
                    </button>
                  </div>
                </div>
              )}

              {boothPhase === 'active' && (
                <>
                  <div className="camera-frame-guide">
                    <span>Encuadrá medio cuerpo + tu cartel o cotillón</span>
                  </div>
                  {countdownInfo && (
                    <div className={`countdown-overlay ${countdownInfo.flash ? 'flash' : ''}`}>
                      <span className="countdown-step">
                        POSE {countdownInfo.step} DE {countdownInfo.total}
                      </span>
                      <strong className="countdown-number">{countdownInfo.number}</strong>
                      <span className="countdown-label">{countdownInfo.label}</span>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

        {renderFloatingControls()}
        {renderOperatorDrawer()}
        {renderShareModal()}
      </main>
    )
  }

  // ============================================================================
  // MODO 2 PANTALLAS (SOLO CABINA EN ESTA MACBOOK)
  // ============================================================================
  return (
    <main className="app-shell layout-booth">
      <section className="workspace-grid">
        <section className="panel booth-panel">
          <div className={`camera-frame ${gestureDetected ? 'v-detected' : ''}`}>
            <video ref={videoRef} muted playsInline />

            {!cameraActive && (
              <div className="camera-activate-overlay">
                <button
                  type="button"
                  className="big-activate-btn"
                  disabled={!visionReady}
                  onClick={() => startCamera(deviceId)}
                >
                  {visionReady ? 'Activar Cámara de la Cabina' : 'Cargando modelos locales…'}
                </button>
              </div>
            )}

            <div className="camera-frame-guide">
              <span>Encuadrá medio cuerpo + tu cartel o cotillón</span>
            </div>

            <div className="camera-corner-v">
              <VictoryHandIllustration active={gestureDetected} progress={holdProgress} compact />
            </div>

            {countdownInfo && (
              <div className={`countdown-overlay ${countdownInfo.flash ? 'flash' : ''}`}>
                <span className="countdown-step">
                  POSE {countdownInfo.step} DE {countdownInfo.total}
                </span>
                <strong className="countdown-number">{countdownInfo.number}</strong>
                <span className="countdown-label">{countdownInfo.label}</span>
              </div>
            )}
          </div>

          <VictoryGuide
            gestureActive={gestureDetected}
            holdProgress={holdProgress}
            isCapturing={isCapturing}
            canTrigger={cameraActive && visionReady}
            onManualTrigger={() => beginSequence('manual', 'dancer')}
          />

          <div className="booth-footer-bar">
            <p className="live-status">{status}</p>
            {lastPreviewUrls.length > 0 && (
              <div className="recent-shots" aria-label="Últimas 3 poses recortadas">
                {lastPreviewUrls.map((u, idx) => (
                  <img key={u} src={u} alt={`Pose ${idx + 1}`} />
                ))}
              </div>
            )}
          </div>
        </section>
      </section>

      {renderFloatingControls()}
      {renderOperatorDrawer()}
      {renderShareModal()}
    </main>
  )
}
