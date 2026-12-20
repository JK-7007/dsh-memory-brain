// Offline core only. Trusted adapters must derive source, committed sequence and authorship.
// The cursor counts all source events, including denied or non-archivable events.
export function prepareArchiveBatch(previous, events, classify) {
  if (!Number.isSafeInteger(previous) || previous < -1) throw new TypeError('invalid archive cursor')
  let cursor = previous
  const rows = []
  for (const event of events) {
    if (!Number.isSafeInteger(event?.seq) || event.seq < 0) throw new TypeError('invalid source sequence')
    if (event.seq <= previous) continue
    if (event.seq !== cursor + 1) break
    const result = classify(event)
    if (!result || result.status === 'retry') break
    if (result.status === 'archive') {
      if (!result.row || result.row.seq !== event.seq) throw new TypeError('invalid archive row')
      rows.push(result.row)
    } else if (!['excluded', 'withheld'].includes(result.status)) {
      throw new TypeError('invalid archive disposition')
    }
    cursor = event.seq
  }
  return { previous, cursor, rows }
}

// Single-owner adapter contract: persist and read back the same commit (including
// cursor and stable rows) atomically. This function never returns an advanced
// cursor on an uncertain result; caller must reconcile durable state before retrying.
export async function commitArchiveBatch(batch, persist, readBack) {
  if (batch.cursor === batch.previous) return { status: 'unchanged', cursor: batch.previous }
  const expected = JSON.stringify(batch)
  try {
    await persist(expected)
    if (await readBack() !== expected) return { status: 'unconfirmed', cursor: batch.previous }
    return { status: 'committed', cursor: batch.cursor }
  } catch {
    return { status: 'unconfirmed', cursor: batch.previous }
  }
}
