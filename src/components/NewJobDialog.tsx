import { useEffect, useRef, useState, type FormEvent } from 'react'
import { profileDimension, type TimberProfileSummary } from '../lib/timberProfiles'
import { MAX_TAB_NAME } from '../lib/workspace'

interface NewJobDialogProps {
  open: boolean
  profiles: TimberProfileSummary[]
  /** Selected to begin with, when it exists: the active job's profile. Otherwise the first one is. */
  defaultProfileId: string | null
  /** A name for the new job that no open tab uses yet, after a profile or none. */
  suggestName: (profileName: string | null) => string
  onCreate: (profileId: string | null, name: string) => void
  onClose: () => void
  /** Closes this and leaves for the timber profiles page. */
  onManageProfiles: () => void
}

function nameOf(profiles: TimberProfileSummary[], id: string | null): string | null {
  return profiles.find((profile) => profile.id === id)?.name ?? null
}

type NewJobFormProps = Omit<NewJobDialogProps, 'open'>

/**
 * Asks which timber profile a new job cuts for, and what to call it. It is
 * mounted afresh for each opening, so its state is the opening's starting point.
 */
function NewJobForm({ profiles, defaultProfileId, suggestName, onCreate, onClose, onManageProfiles }: NewJobFormProps) {
  // The active job's profile when it has one, else the first: a job nearly
  // always cuts for a size that is already listed.
  const [profileId, setProfileId] = useState<string | null>(() =>
    profiles.some((profile) => profile.id === defaultProfileId)
      ? defaultProfileId
      : (profiles[0]?.id ?? null),
  )
  const [name, setName] = useState(() => suggestName(nameOf(profiles, profileId)))
  /** Once the user types a name, picking another profile leaves it alone. */
  const [nameEdited, setNameEdited] = useState(false)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  // Once per opening. The callback is read through a ref so that App
  // re-rendering while the dialog is open cannot re-run this and take focus.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeRef.current()
    }
    window.addEventListener('keydown', onKey)
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = previousOverflow
    }
  }, [])

  const profile = profiles.find((candidate) => candidate.id === profileId)

  const pick = (id: string) => {
    const next = id || null
    setProfileId(next)
    if (!nameEdited) setName(suggestName(nameOf(profiles, next)))
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const trimmed = name.trim().slice(0, MAX_TAB_NAME)
    if (!trimmed) return
    onCreate(profileId, trimmed)
  }

  const summary = profile
    ? [profileDimension(profile), profile.species].filter(Boolean).join(' · ')
    : 'No timber profile'

  return (
    <div
      className="modal-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <form
        className="modal narrow"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-job-title"
        onSubmit={submit}
      >
        <header className="modal-head">
          <div>
            <h2 id="new-job-title">New job</h2>
            <p>Each job cuts one timber size. Pick its profile; you can change it later.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close new job" title="Close">
            ×
          </button>
        </header>

        <div className="modal-body new-job-fields">
          <label className="stack">
            <span>Timber profile</span>
            <select
              className="field select"
              aria-label="Timber profile for the new job"
              value={profileId ?? ''}
              autoFocus
              onChange={(event) => pick(event.target.value)}
            >
              <option value="">No timber profile</option>
              {profiles.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name} · {profileDimension(candidate)}
                </option>
              ))}
            </select>
          </label>

          {profiles.length === 0 && (
            <p className="helper">
              No timber profiles yet.{' '}
              <button type="button" className="link" onClick={onManageProfiles}>
                Add a timber profile
              </button>{' '}
              or start this job without one.
            </p>
          )}

          <label className="stack">
            <span>Job name</span>
            <input
              className="field"
              value={name}
              aria-label="Job name"
              autoComplete="off"
              maxLength={MAX_TAB_NAME}
              placeholder="Job 1"
              onChange={(event) => {
                setName(event.target.value)
                setNameEdited(true)
              }}
            />
          </label>
        </div>

        <footer className="modal-foot">
          <span className="micro">{summary}</span>
          <div className="modal-foot-actions">
            <button type="button" className="ghost small" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="primary small" disabled={!name.trim()}>
              Create job
            </button>
          </div>
        </footer>
      </form>
    </div>
  )
}

export function NewJobDialog({ open, ...form }: NewJobDialogProps) {
  if (!open) return null
  return <NewJobForm {...form} />
}
