import { prepareArchiveBatch } from './archive-commit.js'
import { classifyArchiveRow } from './archive-classify.js'

// Accounting for one isolated preparation window, not a durable commit receipt.
// Do not export source IDs, event IDs, queries or content in the report.
export function prepareArchiveCoverage(previous, events, classify) {
  const counts = { indexed: 0, unclassified: 0, missing: 0, denied: 0, retry: 0 }
  const incoming = [...events]
  for (const event of incoming) {
    if (!Number.isSafeInteger(event?.seq) || event.seq < 0) throw new TypeError('invalid source sequence')
  }
  const pending = incoming.filter(event => event.seq > previous)
  let stop = null
  const batch = prepareArchiveBatch(previous, pending, event => {
    const result = classify(event)
    switch (result?.status) {
      case 'archive': {
        const topic = classifyArchiveRow(result.row)?.topic
        counts[topic && topic !== 'unclassified' ? 'indexed' : 'unclassified']++
        break
      }
      case 'excluded': counts.denied++; break
      case 'withheld': counts.missing++; break
      case 'retry': case undefined: stop = 'classification-retry'; return { status: 'retry' }
    }
    return result
  })
  const settled = counts.indexed + counts.unclassified + counts.missing + counts.denied
  counts.retry = pending.length - settled
  if (counts.retry && !stop) stop = 'sequence-discontinuity'
  return { batch, coverage: { inspected: pending.length, alreadyProcessed: incoming.length - pending.length, counts, stop } }
}
