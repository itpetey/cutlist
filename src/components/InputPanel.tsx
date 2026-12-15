import { Link } from 'react-router'
import { NumField } from './NumField'
import { PlusIcon, TrashIcon } from './icons'
import {
  formatNumber,
  newPart,
  TIME_LIMITS,
  type Job,
  type JobSettings,
  type PartRow,
  type StockRow,
} from '../lib/job'
import { formatMoney } from '../lib/format'
import { profileDimension, type TimberProfileSummary } from '../lib/timberProfiles'

interface InputPanelProps {
  /** What the user types into the job: its parts and settings. Its stock is its profile's. */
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
  const patchSettings = (patch: Partial<JobSettings>) =>
    onChange({ ...job, settings: { ...job.settings, ...patch } })

  const patchPart = (id: string, patch: Partial<PartRow>) =>
    onChange({
      ...job,
      parts: job.parts.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    })

  const removePart = (id: string) =>
    onChange({ ...job, parts: job.parts.filter((p) => p.id !== id) })

  const profile = profiles.find((candidate) => candidate.id === profileId)
  // A job keeps its selection even after that profile is deleted, so it can say so.
  const missing = !!profileId && !profile

  return (
    <aside className="input-panel">
      <section className="card panel-section">
        <div className="section-head">
          <h2>Timber profile</h2>
          <span className="micro">{profile ? profileDimension(profile) : missing ? 'Not found' : 'None'}</span>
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
          <>
            <p className="helper">
              The job cuts from this profile’s stock.
              {profile.jobCount > 0 && ` Used by ${profile.jobCount} job${profile.jobCount === 1 ? '' : 's'}.`}
            </p>
            <StockSummary stocks={profile.stocks} />
          </>
        ) : missing ? (
          <p className="helper">
            The profile this job selected no longer exists, so it has no stock. Choose another.
          </p>
        ) : (
          <p className="helper">
            A job cuts from the stock of its timber profile, so it needs one.{' '}
            <Link className="text-link" to="/timber-profiles">
              Manage timber profiles
            </Link>
          </p>
        )}
      </section>

      <section className="card panel-section">
        <div className="section-head">
          <h2>Cutting setup</h2>
          <span className="micro">Applies to every board</span>
        </div>

        <div className="settings-grid">
          <label className="stack">
            <span>
              Kerf / blade <em>mm</em>
            </span>
            <NumField
              value={job.settings.kerf}
              onChange={(v) => patchSettings({ kerf: v ?? 0 })}
              ariaLabel="Kerf or blade thickness in millimetres"
            />
          </label>
          <label className="stack">
            <span>
              Min. usable offcut <em>mm</em>
            </span>
            <NumField
              value={job.settings.minRemnant}
              onChange={(v) => patchSettings({ minRemnant: v ?? 0 })}
              ariaLabel="Minimum length for an offcut to count as reusable, in millimetres"
            />
          </label>
          <label className="stack">
            <span>
              Left trim <em>mm</em>
            </span>
            <NumField
              value={job.settings.leftTrim}
              onChange={(v) => patchSettings({ leftTrim: v ?? 0 })}
              ariaLabel="Left end trim in millimetres"
            />
          </label>
          <label className="stack">
            <span>
              Right trim <em>mm</em>
            </span>
            <NumField
              value={job.settings.rightTrim}
              onChange={(v) => patchSettings({ rightTrim: v ?? 0 })}
              ariaLabel="Right end trim in millimetres"
            />
          </label>
        </div>

        <label className="stack effort">
          <span>Solve effort</span>
          <select
            className="field select"
            value={job.settings.timeLimitMs}
            onChange={(e) => patchSettings({ timeLimitMs: Number(e.target.value) })}
          >
            {TIME_LIMITS.map((limit) => (
              <option key={limit.value} value={limit.value}>
                {limit.label}
              </option>
            ))}
          </select>
        </label>

        <p className="helper">Kerf is charged between parts.</p>
      </section>

      <section className="card panel-section">
        <div className="section-head">
          <h2>Required parts</h2>
          <span className="micro">
            {job.parts.reduce((n, p) => n + (p.qty > 0 ? p.qty : 0), 0)} pieces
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

      <button
        type="button"
        className={solving ? 'ghost solve-wide' : 'primary solve-wide'}
        onClick={solving ? onCancel : onOptimise}
      >
        {solving ? 'Stop search' : 'Optimise cutting plan'}
      </button>

      <details className="how card">
        <summary>How the optimiser works</summary>
        <div className="how-body">
          <p>
            Every run solves <strong>both</strong> objectives with an exact branch-and-bound search over
            cutting patterns. <strong>Price</strong> minimises the total purchase, then material used.{' '}
            <strong>Waste</strong> minimises material, then price. The best plan is shown with a proof
            badge when the search completes.
          </p>
          <p>
            The search runs in <strong>Rust compiled to WebAssembly</strong> and memoises residual
            cutting states so equivalent board orders are explored only once.
          </p>
          <p>
            Prices are per stock piece, so a single long board is compared fairly against several short
            ones, including limited quantities. Kerf is counted between parts; the final cut comes out
            of the offcut.
          </p>
        </div>
      </details>
    </aside>
  )
}
