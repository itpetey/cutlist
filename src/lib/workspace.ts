import type { Objective, SolveResult } from './solverTypes'
import { jobKey, loadJob, normaliseJob, uid, type Job } from './job'
import type { TimberProfile } from './timberProfiles'

/**
 * A workspace tab is one complete job plus the results that belong to the
 * snapshot of that job (`solvedJob`). Editing `job` after a solve leaves the
 * results in place, marked stale, so the previous plan remains inspectable.
 *
 * Each job stands for one timber size, the profile it selects, and is cut
 * from that profile's stock. So `job` holds only what the user types into the
 * job, its parts and settings; the stock is the profile's, and a change to
 * either marks the plan stale. See `effectiveJob`.
 */
export interface JobTab {
  id: string
  name: string
  /** The `TimberProfile` this job cuts from; null when it has none, and then it has no stock. */
  profileId: string | null
  job: Job
  view: Objective
  price: SolveResult | null
  waste: SolveResult | null
  solvedJob: Job | null
  solvedKey: string | null
}

export interface Workspace {
  tabs: JobTab[]
  activeTabId: string
}

const WORKSPACE_KEY = 'cutlist.workspace.v1'
export const MAX_TAB_NAME = 60

export function createTab(job: Job, name: string, profileId: string | null = null): JobTab {
  return {
    id: uid('tab'),
    name,
    profileId,
    job,
    view: 'price',
    price: null,
    waste: null,
    solvedJob: null,
    solvedKey: null,
  }
}

export function cloneJob(job: Job): Job {
  return JSON.parse(JSON.stringify(job)) as Job
}

/**
 * The job as it is solved and shown: its parts and settings, cut from the
 * stock of its profile. With no profile there is no stock, so nothing can be
 * cut until one is selected.
 */
export function effectiveJob(tab: JobTab, profile: TimberProfile | undefined): Job {
  return { ...tab.job, stocks: profile ? profile.stocks : [] }
}

export function hasResults(tab: JobTab): boolean {
  return !!(tab.price || tab.waste)
}

/** A plan is current while the job, its profile's stock included, is as it was solved. */
function planIsCurrent(tab: JobTab, profile: TimberProfile | undefined): boolean {
  return hasResults(tab) && tab.solvedKey === jobKey(effectiveJob(tab, profile))
}

export function isTabStale(tab: JobTab, profile?: TimberProfile): boolean {
  return hasResults(tab) && !planIsCurrent(tab, profile)
}

export function isTabSolved(tab: JobTab, profile?: TimberProfile): boolean {
  return planIsCurrent(tab, profile)
}

function isResult(value: unknown, mode: Objective): value is SolveResult {
  if (!value || typeof value !== 'object') return false
  const result = value as Partial<SolveResult>
  return (
    result.mode === mode &&
    Array.isArray(result.boards) &&
    Array.isArray(result.unmakeable) &&
    Array.isArray(result.notes) &&
    typeof result.totalPriceCents === 'number' &&
    typeof result.totalStockUm === 'number'
  )
}

/**
 * A job as the user types into it: its parts and settings. It carries no
 * stock; that is its profile's (see `effectiveJob`). Only a solved plan's
 * snapshot keeps the stock it was computed from.
 */
function withoutStock(job: Job): Job {
  return job.stocks.length === 0 ? job : { ...job, stocks: [] }
}

function normaliseTabs(raw: unknown): JobTab[] {
  if (!Array.isArray(raw)) return []
  const tabs: JobTab[] = []
  const ids = new Set<string>()

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const candidate = item as Partial<JobTab> & Record<string, unknown>
    const parsed = normaliseJob(candidate.job)
    if (!parsed) continue
    const job = withoutStock(parsed)

    let id = typeof candidate.id === 'string' && candidate.id ? candidate.id : uid('tab')
    if (ids.has(id)) id = uid('tab')
    ids.add(id)

    const name =
      typeof candidate.name === 'string' && candidate.name.trim()
        ? candidate.name.trim().slice(0, MAX_TAB_NAME)
        : 'Job'
    let view: Objective = candidate.view === 'waste' ? 'waste' : 'price'
    // The id is kept even when its profile is gone: the panel then says so
    // and offers another, rather than silently dropping the selection.
    const profileId =
      typeof candidate.profileId === 'string' && candidate.profileId ? candidate.profileId : null

    let price = isResult(candidate.price, 'price') ? candidate.price : null
    let waste = isResult(candidate.waste, 'waste') ? candidate.waste : null
    let solvedJob = normaliseJob(candidate.solvedJob)
    let solvedKey = typeof candidate.solvedKey === 'string' ? candidate.solvedKey : null

    if (!price && !waste) {
      solvedJob = null
      solvedKey = null
    } else if (!solvedJob || !solvedKey || jobKey(solvedJob) !== solvedKey) {
      price = null
      waste = null
      solvedJob = null
      solvedKey = null
    } else if (jobKey(job) === solvedKey) {
      // The current job is exactly the snapshot; no need to keep a second copy.
      solvedJob = job
    }

    if (view === 'price' && !price) view = 'waste'
    if (view === 'waste' && !waste) view = 'price'

    tabs.push({ id, name, profileId, job, view, price, waste, solvedJob, solvedKey })
  }

  return tabs
}

export function normaliseWorkspace(input: unknown): Workspace | null {
  if (!input || typeof input !== 'object') return null
  const raw = input as { activeTabId?: unknown; tabs?: unknown }
  const tabs = normaliseTabs(raw.tabs)
  if (tabs.length === 0) return null
  const activeTabId =
    typeof raw.activeTabId === 'string' && tabs.some((tab) => tab.id === raw.activeTabId)
      ? raw.activeTabId
      : tabs[0].id
  return { tabs, activeTabId }
}

/** Loads the pre-project single workspace, used to seed the first project. */
export function loadWorkspace(): Workspace {
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(WORKSPACE_KEY)
      if (raw) {
        const workspace = normaliseWorkspace(JSON.parse(raw))
        if (workspace) return workspace
      }
    } catch {
      // Corrupt or unavailable storage: fall back to the legacy single job.
    }
  }

  // Only the parts and settings of the old job are carried over: its stock is
  // not, as stock is a timber profile's now.
  const tab = createTab(withoutStock(loadJob()), 'Job 1')
  return { tabs: [tab], activeTabId: tab.id }
}

export function nextJobName(tabs: JobTab[]): string {
  const names = new Set(tabs.map((tab) => tab.name))
  let n = 1
  while (names.has(`Job ${n}`)) n++
  return `Job ${n}`
}

/**
 * What a new job is called: after its timber profile, so the tabs of a project
 * read as its cut list of sizes, or "Job n" for a job without one.
 */
export function newJobName(tabs: JobTab[], profileName: string | null): string {
  const base = profileName?.trim().slice(0, MAX_TAB_NAME)
  return base ? uniqueName(tabs, base) : nextJobName(tabs)
}

export function uniqueName(tabs: JobTab[], base: string): string {
  const names = new Set(tabs.map((tab) => tab.name))
  if (!names.has(base)) return base
  let n = 2
  while (names.has(`${base} ${n}`)) n++
  return `${base} ${n}`
}

/**
 * "Job 1" -> "Job 1 copy" -> "Job 1 copy 2" rather than stacking "copy copy".
 */
export function copyName(tabs: JobTab[], sourceName: string): string {
  const root = sourceName.replace(/ copy(?: \d+)?$/, '')
  return uniqueName(tabs, `${root} copy`)
}
