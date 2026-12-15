import type { ReactNode } from 'react'
import type { SyncStatus } from '../lib/remote'

interface AppFooterProps {
  sync: SyncStatus
  /** The note on the left; the workspace says how prices are given. */
  note?: ReactNode
}

/** Says where things are saved. Shared by every page. */
export function AppFooter({ sync, note }: AppFooterProps) {
  return (
    <footer className="app-footer">
      {note && <span>{note}</span>}
      <span>
        {sync.mode === 'server'
          ? 'Projects and timber profiles sync to the Cutlist server.'
          : sync.mode === 'checking'
            ? 'Projects are saved in this browser.'
            : 'Projects are saved in this browser only.'}
      </span>
    </footer>
  )
}
