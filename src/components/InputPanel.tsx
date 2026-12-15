import { Link } from 'react-router'
import { NumField } from './NumField'
import { BoltIcon, PlusIcon, StopIcon, TrashIcon } from './icons'
import { formatNumber, newPart, type Job, type PartRow, type StockRow } from '../lib/job'
import { formatMoney } from '../lib/format'
import { profileDimension, type TimberProfileSummary } from '../lib/timberProfiles'

interface InputPanelProps {
  /** What the user types into the job: its parts. Its stock is its profile's; its setup is the project's. */
  job: Job
  onChange: (job: Job) => void
  onOptimise: () => void
  onCancel: () => void
  solving: boolean
  /** The timber profile the job selects, and every profile it could select. */
  profileId: string | null
  profiles: TimberProfileSummary[]
  onProfileChange: (id: string | null) => void
}

/** The stock a job cuts from, as its profile lists it: for looking at, not editing. */
function StockSummary({ stocks }: { stocks: StockRow[] }) {
  if (stocks.length === 0) {
    return (
      <p className="helper">
        This profile has no stock lengths yet. Add them on the{' '}
        <Link className="text-link" to="/timber-profiles">
          timber profiles page
        </Link>
        .
      </p>
    )
  }
  return (
    <ul className="stock-summary" aria-label="Stock this job cuts from">
      {stocks.map((stock) => (
        <li key={stock.id}>
          <span className="stock-summary-name">{stock.name.trim() || 'Stock'}</span>
          <span>{formatNumber(stock.length, 1)} mm</span>
          <span>{formatMoney(Math.round(stock.price * 100))} each</span>
          <span>{stock.qty === null ? 'unlimited' : `${formatNumber(stock.qty, 0)} available`}</span>
        </li>
      ))}
    </ul>
  )
}

export function InputPanel({
  job,
  onChange,
  onOptimise,
  onCancel,
  solving,
  profileId,
  profiles,
  onProfileChange,
}: InputPanelProps) {
  const patchPart = (id: string, patch: Partial<PartRow>) =>
    onChange({
      ...job,
      parts: job.parts.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    })

  const removePart = (id: string) => onChange({ ...job, parts: job.parts.filter((p) => p.id !== id) })
  const pieceCount = job.parts.reduce((n, p) => n + (p.qty > 0 ? p.qty : 0), 0)

  const profile = profiles.find((candidate) => candidate.id === profileId)
  // A job keeps its selection even after that profile is deleted, so it can say so.
  const missing = !!profileId && !profile

  return (
    <aside className="input-panel">
      <section className="card panel-section">
        <div className="section-head">
          <h2>Timber profile</h2>
          <span className="micro">
            {profile ? profileDimension(profile) : missing ? 'Not found' : 'None'}
          </span>
        </div>

        <select
          className="field select profile-picker"
          aria-label="Timber profile"
          value={profileId ?? ''}
          onChange={(event) => onProfileChange(event.target.value || null)}
        >
          <option value="">No timber profile</option>
          {missing && <option value={profileId ?? ''}>Deleted profile</option>}
          {profiles.map((candidate) => (
            <option key={candidate.id} value={candidate.id}>
              {candidate.name} · {profileDimension(candidate)}
            </option>
          ))}
        </select>

        {profile ? (
          <StockSummary stocks={profile.stocks} />
        ) : missing ? (
          <p className="helper">
            This job’s timber profile was deleted, so it has no stock. Choose another.
          </p>
        ) : (
          <p className="helper">
            This job has no timber profile yet, so no stock to cut from.{' '}
            <Link className="text-link" to="/timber-profiles">
              Manage timber profiles
            </Link>
          </p>
        )}
      </section>

      <section className="card panel-section">
        <div className="section-head">
          <h2>Required parts</h2>
          <span className="micro">
            {pieceCount} piece{pieceCount === 1 ? '' : 's'}
          </span>
        </div>

        {job.parts.length === 0 ? (
          <p className="empty-rows">No parts yet. Add the pieces you need to cut.</p>
        ) : (
          <table className="rows part-rows">
            <colgroup>
              <col style={{ width: '44%' }} />
              <col style={{ width: '29%' }} />
              <col style={{ width: '17%' }} />
              <col style={{ width: '10%' }} />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Label</th>
                <th scope="col">Length mm</th>
                <th scope="col">Qty</th>
                <th scope="col">
                  <span className="sr-only">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {job.parts.map((part) => (
                <tr key={part.id}>
                  <td>
                    <input
                      className="field name"
                      value={part.label}
                      aria-label="Part label"
                      autoComplete="off"
                      onChange={(e) => patchPart(part.id, { label: e.target.value })}
                    />
                  </td>
                  <td>
                    <NumField
                      value={part.length}
                      onChange={(v) => patchPart(part.id, { length: v ?? 0 })}
                      ariaLabel={`Length of ${part.label || 'part'} in millimetres`}
                    />
                  </td>
                  <td>
                    <NumField
                      value={part.qty}
                      onChange={(v) => patchPart(part.id, { qty: v ?? 0 })}
                      ariaLabel={`Quantity of ${part.label || 'part'}`}
                    />
                  </td>
                  <td>
                    <button
                      type="button"
                      className="icon-btn danger"
                      onClick={() => removePart(part.id)}
                      aria-label={`Remove ${part.label || 'part'}`}
                      title="Remove part"
                    >
                      <TrashIcon />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <button
          type="button"
          className="add-row"
          onClick={() => onChange({ ...job, parts: [...job.parts, newPart()] })}
        >
          <PlusIcon /> Add part
        </button>
      </section>

      {/* The one primary action. It stays in view while the panel scrolls. */}
      <div className="panel-foot">
        <button
          type="button"
          className={solving ? 'ghost solve-wide' : 'primary solve-wide'}
          onClick={solving ? onCancel : onOptimise}
        >
          {solving ? (
            <>
              <StopIcon /> Stop
            </>
          ) : (
            <>
              <BoltIcon /> Optimise
            </>
          )}
        </button>
      </div>
    </aside>
  )
}
