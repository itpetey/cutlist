import { formatTime } from '../lib/format'
import type { SyncStatus } from '../lib/remote'
import { CheckIcon } from './icons'

interface SaveStatusLineProps {
  sync: SyncStatus
  lastSavedAt: number | null
  onSaveNow: () => void
}

/** Where things stand: saved in the browser, waiting for the server, or synced. */
function statusText(sync: SyncStatus, lastSavedAt: number | null): string {
  if (sync.busy) return 'Syncing…'
  if (sync.mode === 'checking') return 'Checking for the Cutlist server…'
  const pending = sync.pending
  const changes = `${pending} change${pending === 1 ? '' : 's'}`
  if (sync.mode === 'server') {
    if (pending > 0) return `${changes} waiting to sync`
    return sync.syncedAt ? `Synced at ${formatTime(sync.syncedAt)}` : 'Up to date with the server'
  }
  if (!lastSavedAt) return 'Changes save automatically in this browser'
  const waiting = `${changes} waiting for the server`
  return `Saved at ${formatTime(lastSavedAt)}${pending > 0 ? ` · ${waiting}` : ' in this browser'}`
}

/** The save indicator and **Save now** button, as shown by the project manager. */
export function SaveStatusLine({ sync, lastSavedAt, onSaveNow }: SaveStatusLineProps) {
  const settled = !!lastSavedAt && !sync.busy && sync.mode !== 'checking'
  const label = statusText(sync, lastSavedAt)
  return (
    <div className="save-line">
      <span className="save-status">
        <span className={`save-dot${lastSavedAt && !sync.busy ? ' saved' : ''}`} aria-hidden="true" />
        {settled ? (
          <>
            <CheckIcon /> {label}
          </>
        ) : (
          label
        )}
      </span>
      <button type="button" className="ghost small" onClick={onSaveNow}>
        Save now
      </button>
    </div>
  )
}
