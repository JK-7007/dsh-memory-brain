import { createDesktopArchive } from './archive-desktop.js'
import { createArchiveDesktopHandler } from './archive-desktop-handler.js'

// Composition seam for the desktop host. Importing does not register a route,
// open a partition or enable a source. The host supplies trusted admissions.
export function createArchiveDesktopService({ admit, sameAdmission, resolveGrant, openPartition } = {}) {
  for (const dependency of [admit, sameAdmission, resolveGrant, openPartition]) {
    if (typeof dependency !== 'function') throw new TypeError('Explicit desktop archive adapters required')
  }
  return createArchiveDesktopHandler({ admit, sameAdmission, query: createDesktopArchive({ resolveGrant, openPartition }) })
}
