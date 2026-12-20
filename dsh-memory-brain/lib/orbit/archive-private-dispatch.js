// Isolated delivery boundary. No normal prompt, capture or replay dependency.
// The trusted adapter must pin deliver() to the supplied current route and must
// not record the payload as an ordinary conversation turn.
export function createArchivePrivateDispatch({ resolveLease, recall, deliver }) {
  const keys = ['source', 'owner', 'bot', 'session', 'generation', 'grantVersion']
  const valid = lease => lease?.kind === 'owner-private' && lease.enabled !== false && keys.every(k => typeof lease[k] === 'string' && lease[k])
  return async function dispatch(ingress, question) {
    let attempted = false
    try {
      const first = await resolveLease(ingress)
      if (!valid(first)) return { status: 'denied' }
      const bound = Object.freeze({ kind: first.kind, ...Object.fromEntries(keys.map(k => [k, first[k]])) })
      const result = await recall(ingress, question, bound)
      if (result?.status !== 'evidence') {
        const status = result?.status
        return { status: ['denied','not-found','not-applicable','ambiguous','needs-confirmation'].includes(status) ? status : 'unavailable' }
      }
      const current = await resolveLease(ingress)
      if (!valid(current) || keys.some(k => current[k] !== bound[k])) return { status: 'denied' }
      if (!Array.isArray(result.fragments) || result.fragments.length < 2 || result.fragments.length > 3) return { status: 'unavailable' }
      const fragments = result.fragments.map((f, i) => {
        if (f?.role !== (i ? 'fish' : 'owner') || typeof f.text !== 'string' || !f.text.trim() || Array.from(f.text).length > 400) throw new Error('invalid evidence')
        return { role: f.role, text: f.text, ...(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u.test(f.day ?? '') ? { day: f.day } : {}), ...(f.truncated === true ? { truncated: true } : {}) }
      })
      attempted = true
      const receipt = await deliver(bound, fragments)
      return { status: receipt?.verified === true ? 'verified' : 'unconfirmed' }
    } catch { return { status: attempted ? 'unconfirmed' : 'unavailable' } }
  }
}
