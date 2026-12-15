import { useEffect, useRef } from 'react'
import { TIME_LIMITS, type JobSettings } from '../lib/job'
import { NumField } from './NumField'

interface SetupDialogProps {
  open: boolean
  /** The project whose setup this is. */
  projectName: string
  /** How many of its jobs cut with the setup. */
  jobCount: number
  settings: JobSettings
  onChange: (patch: Partial<JobSettings>) => void
  onClose: () => void
}

/**
 * The cutting setup a project's jobs share: how every board is cut, and how
 * hard the solver tries. Changes apply at once, like everything else in the
 * app, so there is nothing to save: a job last solved with another setup is
 * marked out of date until it is optimised again.
 */
export function SetupDialog({
  open,
  projectName,
  jobCount,
  settings,
  onChange,
  onClose,
}: SetupDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  // Once per opening. The callback is read through a ref so that App
  // re-rendering while the dialog is open cannot re-run this and take focus.
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeRef.current()
    }
    window.addEventListener('keydown', onKey)
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.requestAnimationFrame(() => dialogRef.current?.focus())
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = previousOverflow
    }
  }, [open])

  if (!open) return null

  return (
    <div
      className="modal-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="modal narrow setup-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="setup-title"
        tabIndex={-1}
        ref={dialogRef}
      >
        <header className="modal-head">
          <div>
            <h2 id="setup-title">Project setup</h2>
            <p>
              How every job in {projectName} is cut. Changes apply straight away.
            </p>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close project setup"
            title="Close"
          >
            ×
          </button>
        </header>

        <div className="modal-body setup-fields">
          <div className="setup-grid">
            <label className="stack">
              <span>
                Kerf / blade <em>mm</em>
              </span>
              <NumField
                value={settings.kerf}
                onChange={(v) => onChange({ kerf: v ?? 0 })}
                ariaLabel="Kerf or blade thickness in millimetres"
              />
            </label>
            <label className="stack">
              <span>
                Min. usable offcut <em>mm</em>
              </span>
              <NumField
                value={settings.minRemnant}
                onChange={(v) => onChange({ minRemnant: v ?? 0 })}
                ariaLabel="Minimum length for an offcut to count as reusable, in millimetres"
              />
            </label>
            <label className="stack">
              <span>
                Left trim <em>mm</em>
              </span>
              <NumField
                value={settings.leftTrim}
                onChange={(v) => onChange({ leftTrim: v ?? 0 })}
                ariaLabel="Left end trim in millimetres"
              />
            </label>
            <label className="stack">
              <span>
                Right trim <em>mm</em>
              </span>
              <NumField
                value={settings.rightTrim}
                onChange={(v) => onChange({ rightTrim: v ?? 0 })}
                ariaLabel="Right end trim in millimetres"
              />
            </label>
            <label className="stack span-two">
              <span>Solve effort</span>
              <select
                className="field select"
                aria-label="Solve effort"
                value={settings.timeLimitMs}
                onChange={(e) => onChange({ timeLimitMs: Number(e.target.value) })}
              >
                {TIME_LIMITS.map((limit) => (
                  <option key={limit.value} value={limit.value}>
                    {limit.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="helper">
            Kerf is charged between parts. Offcuts shorter than the minimum count as scrap.
          </p>
        </div>

        <footer className="modal-foot">
          <span className="micro">
            {jobCount} job{jobCount === 1 ? '' : 's'} cut{jobCount === 1 ? 's' : ''} with this setup
          </span>
          <button type="button" className="primary small" onClick={onClose}>
            Done
          </button>
        </footer>
      </div>
    </div>
  )
}
