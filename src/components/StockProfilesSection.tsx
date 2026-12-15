import { useRef, useState, type FormEvent } from 'react'
import { formatTime } from '../lib/format'
import type { StockProfileSummary } from '../lib/stockProfiles'
import { PencilIcon, PlusIcon, TrashIcon } from './icons'

interface StockProfilesSectionProps {
  profiles: StockProfileSummary[]
  /** The active job has stock rows worth saving. */
  canSave: boolean
  defaultName: string
  onSave: (name: string) => void
  onRename: (id: string, name: string) => void
  onDelete: (id: string) => void
}

/** Lists the saved stock profiles; lives inside the Projects dialog. */
export function StockProfilesSection({
  profiles,
  canSave,
  defaultName,
  onSave,
  onRename,
  onDelete,
}: StockProfilesSectionProps) {
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [saveOpen, setSaveOpen] = useState(false)
  const [saveName, setSaveName] = useState('')
  const cancelRename = useRef(false)

  const startRename = (profile: StockProfileSummary) => {
    cancelRename.current = false
    setRenamingId(profile.id)
    setRenameDraft(profile.name)
  }

  const commitRename = () => {
    if (cancelRename.current) {
      cancelRename.current = false
      return
    }
    if (!renamingId) return
    const name = renameDraft.trim()
    if (name) onRename(renamingId, name)
    setRenamingId(null)
  }

  const startSave = () => {
    setSaveOpen(true)
    setSaveName(defaultName)
  }

  const submitSave = (event: FormEvent) => {
    event.preventDefault()
    const name = saveName.trim()
    if (!name) return
    onSave(name)
    setSaveOpen(false)
  }

  return (
    <section className="library-section" aria-labelledby="stock-profiles-title">
      <div className="section-head">
        <h3 id="stock-profiles-title">Stock profiles</h3>
        <button
          type="button"
          className="ghost small"
          onClick={startSave}
          disabled={saveOpen || !canSave}
          title={
            canSave
              ? 'Save the active job’s stock rows as a profile'
              : 'The active job has no stock rows to save yet'
          }
        >
          <PlusIcon /> Save current stock list…
        </button>
      </div>
      <p className="section-note">
        A profile is a named stock list. Load it into any job from the Stock panel; the job gets its
        own copy of the rows and prices.
      </p>

      {profiles.length === 0 && !saveOpen ? (
        <p className="empty-rows">No stock profiles yet.</p>
      ) : (
        <ul className="project-list">
          {profiles.map((profile) => (
            <li className="profile-row" key={profile.id}>
              {renamingId === profile.id ? (
                <input
                  className="field project-rename"
                  value={renameDraft}
                  autoFocus
                  aria-label="Stock profile name"
                  onFocus={(event) => event.currentTarget.select()}
                  onChange={(event) => setRenameDraft(event.target.value)}
                  onBlur={commitRename}
                  onKeyDown={(event) => {
                    event.stopPropagation()
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      event.currentTarget.blur()
                    } else if (event.key === 'Escape') {
                      event.preventDefault()
                      cancelRename.current = true
                      setRenamingId(null)
                    }
                  }}
                />
              ) : (
                <div className="project-open project-static">
                  <span className="project-row-name">{profile.name}</span>
                  <span className="project-meta">
                    {profile.stockCount} size{profile.stockCount === 1 ? '' : 's'} · edited{' '}
                    {formatTime(profile.updatedAt)}
                  </span>
                </div>
              )}

              <button
                type="button"
                className="icon-btn"
                onClick={() => startRename(profile)}
                aria-label={`Rename ${profile.name}`}
                title="Rename stock profile"
              >
                <PencilIcon />
              </button>
              <button
                type="button"
                className="icon-btn danger"
                onClick={() => onDelete(profile.id)}
                aria-label={`Delete ${profile.name}`}
                title="Delete stock profile"
              >
                <TrashIcon />
              </button>
            </li>
          ))}
        </ul>
      )}

      {saveOpen && (
        <form className="save-as-panel" onSubmit={submitSave}>
          <label className="stack save-as-label">
            <span>New stock profile name</span>
            <input
              className="field"
              value={saveName}
              autoFocus
              aria-label="New stock profile name"
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setSaveName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  event.stopPropagation()
                  setSaveOpen(false)
                }
              }}
            />
          </label>
          <div className="save-as-actions">
            <button type="submit" className="primary small" disabled={!saveName.trim()}>
              Save profile
            </button>
            <button type="button" className="ghost small" onClick={() => setSaveOpen(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  )
}
