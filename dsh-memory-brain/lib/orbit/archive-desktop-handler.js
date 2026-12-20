// Transport adapter for isolated integration; no route registered by importing.
const STATUS = { ok: 200, stale: 409, 'not-found': 404, invalid: 400, denied: 403, unavailable: 503 }
const KEYS = new Set(['source', 'mode', 'id', 'version', 'query', 'day', 'speaker', 'offset', 'limit'])
const SPEAKERS = new Set(['owner', 'dad', 'fish', 'other', 'unknown'])
function validDay(day) {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(day)) return false
  const date = new Date(`${day}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day
}
// Adapters returning fresh principal objects must supply a comparison of trusted
// admission identities, not just compare their roles.
export function createArchiveDesktopHandler({ admit, query, sameAdmission = Object.is }) {
  return async function handle(request) {
    const send = (status, body) => ({ status, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' }, body })
    try {
      const principal = await admit(request)
      if (!principal) return send(401, { status: 'unauthenticated' })
      if (principal.kind !== 'owner') return send(403, { status: 'denied' })
      if (request.method !== 'GET') return send(405, { status: 'method-not-allowed' })
      if (typeof request.url !== 'string' || request.url.length > 8192) return send(400, { status: 'invalid' })
      const params = new URL(request.url, 'http://localhost').searchParams
      const options = Object.create(null)
      for (const [key, value] of params) {
        if (!KEYS.has(key) || Object.hasOwn(options, key) || value.length > 4096) return send(400, { status: 'invalid' })
        if (key === 'limit' || key === 'offset') {
          if (!/^\d{1,10}$/.test(value)) return send(400, { status: 'invalid' })
          options[key] = Number(value)
        } else {
          if ((key === 'day' && !validDay(value)) || (key === 'speaker' && !SPEAKERS.has(value))) return send(400, { status: 'invalid' })
          options[key] = value
        }
      }
      const result = await query({ kind: 'desktop-owner', principal }, options)
      // Source grants are rechecked by query; independently recheck the HTTP
      // caller before releasing the projection in case the session expired.
      const current = await admit(request)
      if (!current) return send(401, { status: 'unauthenticated' })
      if (current.kind !== 'owner' || sameAdmission(principal, current) !== true) return send(403, { status: 'denied' })
      return Object.hasOwn(STATUS, result?.status) ? send(STATUS[result.status], result) : send(503, { status: 'unavailable' })
    } catch { return send(503, { status: 'unavailable' }) }
  }
}
