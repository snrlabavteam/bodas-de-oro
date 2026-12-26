export function getAppBaseUrl() {
  if (typeof window !== 'undefined' && window.location) {
    return new URL(import.meta.env.BASE_URL || './', window.location.href).href
  }
  return './'
}

export function assetUrl(relativePath) {
  const clean = String(relativePath || '').replace(/^\/+/, '')
  return `${getAppBaseUrl()}${clean}`
}
