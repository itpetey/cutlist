import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { formatTime } from '../lib/format'
import { newStock } from '../lib/job'
import type { SyncStatus } from '../lib/remote'
import {
  MAX_PROFILE_NAME,
  MAX_PROFILE_SPECIES,
  profileDimension,
  suggestTimberProfileName,
  type TimberProfileFields,
  type TimberProfileSummary,
} from '../lib/timberProfiles'
import { AppFooter } from './AppFooter'
import { AppHeader } from './AppHeader'
import { SaveStatusLine } from './SaveStatusLine'
import { StockRows } from './StockRows'
import { BackIcon, PencilIcon, PlusIcon, TrashIcon } from './icons'
import { NumField } from './NumField'

interface ProfileFormProps {
  initial: TimberProfileFields
  submitLabel: string
  onSubmit: (fields: TimberProfileFields) => void
  onCancel: () => void
}

/**
 * The fields of one profile, for adding one or editing it in place. The name
 * follows the size and species until the user types a name of their own.
 */
function ProfileForm({ initial, submitLabel, onSubmit, onCancel }: ProfileFormProps) {
  const [thickness, setThickness] = useState(initial.thickness)
  const [width, setWidth] = useState(initial.width)
  const [species, setSpecies] = useState(initial.species)
  // A profile with no lengths yet opens with one blank row to type into.
  const [stocks, setStocks] = useState(() =>
    initial.stocks.length > 0 ? initial.stocks.slice() : [newStock()],
  )
  const [typedName, setTypedName] = useState(initial.name)
  const [nameEdited, setNameEdited] = useState(initial.name !== '')
  const suggested = suggestTimberProfileName({ thickness, width, species })
  const name = nameEdited ? typedName : suggested

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) return
    onSubmit({
      name: trimmed,
      thickness,
      width,
      species: species.trim(),
      // Rows nothing was typed into are not worth keeping.
      stocks: stocks.filter((stock) => stock.length > 0),
    })
  }

  return (
    <form className="profile-form" onSubmit={submit}>
      <div className="profile-grid">
        <label className="stack">
          <span>
            Thickness <em>mm</em>
          </span>
          <NumField
            value={thickness}
            onChange={(value) => setThickness(value ?? 0)}
            ariaLabel="Profile thickness in millimetres"
          />
        </label>
        <label className="stack">
          <span>
            Width <em>mm</em>
          </span>
          <NumField
            value={width}
            onChange={(value) => setWidth(value ?? 0)}
            ariaLabel="Profile width in millimetres"
          />
        </label>
        <label className="stack span-two">
          <span>
            Species / grade <em>optional</em>
          </span>
          <input
            className="field"
            value={species}
            placeholder="Pine MGP10"
            aria-label="Profile species or grade"
            autoComplete="off"
            maxLength={MAX_PROFILE_SPECIES}
            onChange={(event) => setSpecies(event.target.value)}
          />
        </label>
        <label className="stack span-two">
          <span>Profile name</span>
          <input
            className="field name"
            value={name}
            placeholder="Timber profile"
            aria-label="Timber profile name"
            autoComplete="off"
            maxLength={MAX_PROFILE_NAME}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => {
              setTypedName(event.target.value)
              setNameEdited(true)
            }}
          />
        </label>
      </div>
      {!nameEdited && suggested && (
        <p className="helper">The name follows the size until you change it.</p>
      )}

      <div className="stock-field">
        <div className="section-head">
          <h3>Stock lengths</h3>
          <span className="micro">
            {stocks.length} size{stocks.length === 1 ? '' : 's'} · price per piece
          </span>
        </div>
        <StockRows rows={stocks} onChange={setStocks} />
        <p className="helper">
          The lengths this size can be bought in. Every job that selects the profile cuts from
          them; a blank quantity means unlimited.
        </p>
      </div>

      <div className="save-as-actions">
        <button type="button" className="ghost small" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="primary small" disabled={!name.trim()}>
          {submitLabel}
        </button>
      </div>
    </form>
  )
}

const blankFields: TimberProfileFields = { name: '', thickness: 0, width: 0, species: '', stocks: [] }

/** The one line under a profile's name: its size, species, stock, use and last edit. */
function details(profile: TimberProfileSummary): string {
  const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`
  const jobs =
    profile.jobCount === 0 ? 'Not used yet' : `Used by ${count(profile.jobCount, 'job')}`
  return [
    profileDimension(profile),
    profile.species || 'Species not set',
    profile.stocks.length === 0 ? 'No stock lengths yet' : count(profile.stocks.length, 'stock size'),
    jobs,
    `edited ${formatTime(profile.updatedAt)}`,
  ].join(' · ')
}

type FormState = { mode: 'create' } | { mode: 'edit'; profile: TimberProfileSummary } | null

interface TimberProfilesPageProps {
  profiles: TimberProfileSummary[]
  /** The project **Back** returns to. */
  projectName: string
  lastSavedAt: number | null
  storageWarning: string | null
  sync: SyncStatus
  onCreate: (fields: TimberProfileFields) => void
  onUpdate: (id: string, fields: TimberProfileFields) => void
  onDelete: (id: string) => void
  onSaveNow: () => void
}

/** Manages the timber profiles: the sizes, and the stock, that every project's jobs cut from. */
export function TimberProfilesPage({
  profiles,
  projectName,
  lastSavedAt,
  storageWarning,
  sync,
  onCreate,
  onUpdate,
  onDelete,
  onSaveNow,
}: TimberProfilesPageProps) {
  // One form at a time: a new profile, or one being edited in place.
  const [form, setForm] = useState<FormState>(null)

  return (
    <>
      <div className="sticky-header">
        <AppHeader
          actions={
            <Link className="ghost small back-link" to="/">
              <BackIcon /> Back to {projectName}
            </Link>
          }
        />
      </div>

      <main className="page">
        <div className="page-head">
          <div>
            <h1>Timber profiles</h1>
            <p>
              Each job cuts from the stock of one timber profile: its size, and the lengths and
              prices it can be bought in. Keep those here; pick one when you add a job, and change
              it any time from the job’s panel.
            </p>
          </div>
          <button
            type="button"
            className="ghost"
            onClick={() => setForm({ mode: 'create' })}
            disabled={form !== null}
          >
            <PlusIcon /> New timber profile
          </button>
        </div>

        <div className="profiles-body">
          {storageWarning && (
            <div className="banner warn">
              <span>{storageWarning}</span>
            </div>
          )}
          {sync.mode !== 'checking' && sync.warning && (
            <div className="banner warn">
              <span>{sync.warning}</span>
            </div>
          )}

          {form?.mode === 'create' && (
            <div className="card profile-card">
              <ProfileForm
                initial={blankFields}
                submitLabel="Add profile"
                onSubmit={(fields) => {
                  onCreate(fields)
                  setForm(null)
                }}
                onCancel={() => setForm(null)}
              />
            </div>
          )}

          {profiles.length === 0 ? (
            form === null && (
              <p className="empty-rows">
                No timber profiles yet. Add the first size you buy, such as 90 × 45 pine.
              </p>
            )
          ) : (
            <ul className="project-list">
              {profiles.map((profile) => {
                const editing = form?.mode === 'edit' && form.profile.id === profile.id
                return (
                  <li className={`profile-row${editing ? ' editing' : ''}`} key={profile.id}>
                    {editing ? (
                      <ProfileForm
                        initial={profile}
                        submitLabel="Save changes"
                        onSubmit={(fields) => {
                          onUpdate(profile.id, fields)
                          setForm(null)
                        }}
                        onCancel={() => setForm(null)}
                      />
                    ) : (
                      <>
                        <div className="project-open project-static">
                          <span className="project-row-name">{profile.name}</span>
                          <span className="project-meta">{details(profile)}</span>
                        </div>
                        <button
                          type="button"
                          className="icon-btn"
                          onClick={() => setForm({ mode: 'edit', profile })}
                          aria-label={`Edit ${profile.name}`}
                          title="Edit timber profile"
                        >
                          <PencilIcon />
                        </button>
                        <button
                          type="button"
                          className="icon-btn danger"
                          onClick={() => onDelete(profile.id)}
                          aria-label={`Delete ${profile.name}`}
                          title="Delete timber profile"
                        >
                          <TrashIcon />
                        </button>
                      </>
                    )}
                  </li>
                )
              })}
            </ul>
          )}

          <SaveStatusLine sync={sync} lastSavedAt={lastSavedAt} onSaveNow={onSaveNow} />
        </div>
      </main>

      <AppFooter sync={sync} />
    </>
  )
}
