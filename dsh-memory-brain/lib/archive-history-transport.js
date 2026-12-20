// Construct only with a host-selected, same-origin route. Never accept a route
// from search state or the archive payload. This transport does not grant access.
export function createArchiveHistoryTransport(route, fetchImpl) {
  if (typeof route !== 'string' || !/^\/[a-z0-9/_-]+$/i.test(route) || route.startsWith('//') || typeof fetchImpl !== 'function') {
    throw new TypeError('invalid archive transport')
  }
  return async function requestArchive(options, { signal } = {}) {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(options ?? {})) {
      if (value !== undefined && value !== null && value !== '') params.set(key, String(value))
    }
    const response = await fetchImpl(`${route}?${params}`, {
      method: 'GET', cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal,
    })
    const body = await response.json()
    signal?.throwIfAborted()
    return body && typeof body.status === 'string' && (response.ok === (body.status === 'ok'))
      ? body : { status: 'unavailable' }
  }
}
