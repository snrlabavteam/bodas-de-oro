const DB_NAME = 'bodas-de-oro-camara'
const DB_VERSION = 2
const CAPTURES_STORE = 'captures'
const SETTINGS_STORE = 'settings'
const SYNC_CHANNEL = 'bodas-de-oro-sync'

export const DEFAULT_SETTINGS = {
  bannerTitle: '50 años de lealtad',
  bannerSubtitle: 'BODAS DE ORO · CARNAVAL EN LA PLAYA',
  protagonistNames: 'Ana y Adolfo',
  dancerSize: 1.0,
  autoShrinkCrowd: true,
  boothWindow: null, // { cxRatio, cyRatio, widthRatio } cuando el usuario mueve o redimensiona la ventana de cámara
  cutoutMode: 'rmbg',
  cutThreshold: 0.45,
  motionSensitivity: 55,
  mirrorOutput: false,
  consentAccepted: true
}

let dbPromise = null

function openDb() {
  if (dbPromise) return dbPromise

  dbPromise = new Promise((resolve, reject) => {
    let settled = false
    const request = indexedDB.open(DB_NAME, DB_VERSION)

    // Evitar bloqueo indefinido si una pestaña vieja retuvo DB_VERSION = 1 abierta
    const blockTimeout = setTimeout(() => {
      if (!settled) {
        settled = true
        dbPromise = null
        reject(new Error('IndexedDB bloqueada temporalmente por otra pestaña abierta.'))
      }
    }, 2500)

    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(CAPTURES_STORE)) {
        db.createObjectStore(CAPTURES_STORE, { keyPath: 'id' })
      }
      if (!db.objectStoreNames.contains(SETTINGS_STORE)) {
        db.createObjectStore(SETTINGS_STORE, { keyPath: 'key' })
      }
    }

    request.onblocked = () => {
      clearTimeout(blockTimeout)
      if (!settled) {
        settled = true
        dbPromise = null
        reject(new Error('Cerrá otras pestañas antiguas de la app para actualizar la base local.'))
      }
    }

    request.onsuccess = () => {
      clearTimeout(blockTimeout)
      const db = request.result
      // Cerrar limpiamente si otra pestaña pide actualización de versión
      db.onversionchange = () => {
        db.close()
        dbPromise = null
      }
      db.onclose = () => {
        dbPromise = null
      }
      if (!settled) {
        settled = true
        resolve(db)
      }
    }

    request.onerror = () => {
      clearTimeout(blockTimeout)
      if (!settled) {
        settled = true
        dbPromise = null
        reject(request.error)
      }
    }
  })

  return dbPromise
}

let channelInstance = null
function getChannel() {
  if (typeof BroadcastChannel === 'undefined') return null
  if (!channelInstance) channelInstance = new BroadcastChannel(SYNC_CHANNEL)
  return channelInstance
}

export function broadcastChange(type, payload = {}) {
  const ch = getChannel()
  if (ch) ch.postMessage({ type, payload, at: Date.now() })
}

export function subscribeChanges(handler) {
  const ch = getChannel()
  if (!ch) return () => {}
  const listener = event => handler(event.data)
  ch.addEventListener('message', listener)
  return () => ch.removeEventListener('message', listener)
}

export async function saveCaptureRecord(record) {
  const db = await openDb()
  const tx = db.transaction(CAPTURES_STORE, 'readwrite')
  tx.objectStore(CAPTURES_STORE).put(record)
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve
    tx.onerror = () => reject(tx.error)
  })
  broadcastChange('captures-updated', { addedId: record.id })
}

export async function deleteCaptureRecord(id) {
  const db = await openDb()
  const tx = db.transaction(CAPTURES_STORE, 'readwrite')
  tx.objectStore(CAPTURES_STORE).delete(id)
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve
    tx.onerror = () => reject(tx.error)
  })
  broadcastChange('captures-updated', { deletedId: id })
}

export async function clearAllCaptures() {
  const db = await openDb()
  const tx = db.transaction(CAPTURES_STORE, 'readwrite')
  tx.objectStore(CAPTURES_STORE).clear()
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve
    tx.onerror = () => reject(tx.error)
  })
  broadcastChange('captures-updated', { cleared: true })
}

export async function loadAllCaptures(limit = 24) {
  try {
    const db = await openDb()
    const tx = db.transaction(CAPTURES_STORE, 'readonly')
    const request = tx.objectStore(CAPTURES_STORE).getAll()
    const rows = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result || [])
      request.onerror = () => reject(request.error)
    })
    rows.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
    return limit ? rows.slice(-limit) : rows
  } catch (err) {
    console.warn('No se pudieron leer las capturas locales:', err)
    return []
  }
}

/**
 * Guarda únicamente parámetros livianos (texto, sliders, booleanos) sin re-serializar
 * los Blobs pesados de las fotos del balcón en cada tecla o movimiento de slider.
 */
export async function saveSettingsSnapshot(fullSettings) {
  const { protagonistsFrames: _omitted, ...lightSettings } = fullSettings
  const db = await openDb()
  const tx = db.transaction(SETTINGS_STORE, 'readwrite')
  tx.objectStore(SETTINGS_STORE).put({ key: 'app-settings', value: lightSettings })
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve
    tx.onerror = () => reject(tx.error)
  })
  broadcastChange('settings-updated')
  return lightSettings
}

export async function saveProtagonistsFrames(framesOrNull) {
  const db = await openDb()
  const tx = db.transaction(SETTINGS_STORE, 'readwrite')
  const store = tx.objectStore(SETTINGS_STORE)
  if (framesOrNull && framesOrNull.length > 0) {
    store.put({ key: 'protagonists-frames', value: framesOrNull })
  } else {
    store.delete('protagonists-frames')
  }
  // Limpiar campo legacy si quedó dentro de app-settings
  const getReq = store.get('app-settings')
  getReq.onsuccess = () => {
    const val = getReq.result?.value
    if (val && 'protagonistsFrames' in val) {
      delete val.protagonistsFrames
      store.put({ key: 'app-settings', value: val })
    }
  }
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve
    tx.onerror = () => reject(tx.error)
  })
  broadcastChange('protagonists-updated')
}

export async function loadSettings() {
  try {
    const db = await openDb()
    if (!db.objectStoreNames.contains(SETTINGS_STORE)) {
      return { ...DEFAULT_SETTINGS }
    }
    const tx = db.transaction(SETTINGS_STORE, 'readonly')
    const request = tx.objectStore(SETTINGS_STORE).get('app-settings')
    const row = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const { protagonistsFrames: _legacy, ...clean } = row?.value || {}
    return { ...DEFAULT_SETTINGS, ...clean }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

export async function loadProtagonistsFrames() {
  try {
    const db = await openDb()
    if (!db.objectStoreNames.contains(SETTINGS_STORE)) return null
    const tx = db.transaction(SETTINGS_STORE, 'readonly')
    const store = tx.objectStore(SETTINGS_STORE)
    const [dedicated, legacyRow] = await Promise.all([
      new Promise(res => {
        const r = store.get('protagonists-frames')
        r.onsuccess = () => res(r.result?.value || null)
        r.onerror = () => res(null)
      }),
      new Promise(res => {
        const r = store.get('app-settings')
        r.onsuccess = () => res(r.result?.value?.protagonistsFrames || null)
        r.onerror = () => res(null)
      })
    ])
    return dedicated || legacyRow || null
  } catch {
    return null
  }
}

export function frameToUrl(frame) {
  if (!frame) return ''
  if (typeof frame === 'string') return frame
  if (frame instanceof Blob) return URL.createObjectURL(frame)
  return ''
}
