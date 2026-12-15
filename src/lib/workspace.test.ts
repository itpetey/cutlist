import { describe, expect, it } from 'vitest'
import { blankJob, defaultSettings, jobKey, newStock, type JobSettings, type StockRow } from './job'
import type { SolveResult } from './solverTypes'
import { createTimberProfile, type TimberProfile } from './timberProfiles'
import {
  createTab,
  effectiveJob,
  isTabStale,
  isTabSolved,
  newJobName,
  normaliseWorkspace,
  tabsWithSettings,
  withSettings,
  type JobTab,
} from './workspace'

const rows = (): StockRow[] => [
  newStock({ name: '1.2 m offcut', length: 1200, price: 1.5, qty: 4 }),
  newStock({ name: '2.4 m pine', length: 2400, price: 9.9, qty: null }),
]
const profile: TimberProfile = createTimberProfile({
  name: 'Joists',
  thickness: 90,
  width: 45,
  stocks: rows(),
})

// A complete result, so it survives being saved and loaded.
const result: SolveResult = {
  mode: 'price',
  boards: [],
  totalPriceCents: 0,
  totalStockUm: 0,
  totalPartsUm: 0,
  totalKerfUm: 0,
  totalTrimUm: 0,
  wasteUm: 0,
  offcutUm: 0,
  offcutCount: 0,
  boardCounts: {},
  proven: true,
  timedOut: false,
  patternsIncomplete: false,
  nodes: 0,
  elapsedMs: 0,
  unmakeable: [],
  notes: [],
  infeasible: false,
}

/** A job solved from the profile's stock, with the given setup. */
function solvedTab(name: string, settings: JobSettings): JobTab {
  const tab = createTab({ ...blankJob(), settings }, name, profile.id)
  const job = effectiveJob(tab, profile, settings)
  return { ...tab, price: result, solvedJob: job, solvedKey: jobKey(job) }
}

describe('newJobName', () => {
  it('names a job after its profile, keeping the name to itself', () => {
    const taken = createTab(blankJob(), '90 × 45 Pine', 'profile_a')

    expect(newJobName([taken], '90 × 45 Pine')).toBe('90 × 45 Pine 2')
    expect(newJobName([], '  Decking  ')).toBe('Decking')
  })

  it('falls back to the numbered name for a job without a profile', () => {
    expect(newJobName([createTab(blankJob(), 'Job 1')], null)).toBe('Job 2')
    expect(newJobName([createTab(blankJob(), 'Job 1')], '   ')).toBe('Job 2')
  })
})

describe('the profile a job selects', () => {
  it('survives a save and reload, and is null for a job without one', () => {
    const stored = {
      activeTabId: 'tab_a',
      tabs: [
        { id: 'tab_a', name: 'Joists', profileId: 'profile_a', job: blankJob() },
        { id: 'tab_b', name: 'Odd', profileId: 42, job: blankJob() },
        { id: 'tab_c', name: 'Plain', job: blankJob() },
      ],
    }

    const workspace = normaliseWorkspace(JSON.parse(JSON.stringify(stored)))

    expect(workspace?.tabs.map((tab) => tab.profileId)).toEqual(['profile_a', null, null])
  })

  it('is kept through a normalise even when nothing else changes', () => {
    // A tab saved before profiles existed has no profileId at all.
    const tab = createTab(blankJob(), 'Joists')
    const stored = { activeTabId: tab.id, tabs: [{ ...tab, profileId: undefined }] }

    const workspace = normaliseWorkspace(JSON.parse(JSON.stringify(stored)))

    expect(workspace?.tabs[0].profileId).toBeNull()
  })
})

describe('the stock a job cuts from', () => {
  it('is its profile’s; without a profile there is none', () => {
    const tab = createTab(blankJob(), 'Joists', profile.id)
    const { settings } = tab.job

    expect(effectiveJob(tab, profile, settings)).toEqual({ ...tab.job, stocks: profile.stocks })
    expect(effectiveJob(tab, undefined, settings).stocks).toEqual([])
    // The job itself is left as it is.
    expect(tab.job.stocks).toEqual([])
  })

  it('is not carried by a loaded job, which keeps only what the user types into it', () => {
    // A job saved while jobs still held their own stock.
    const tab = createTab({ ...blankJob(), stocks: rows() }, 'Joists')
    const stored = { activeTabId: tab.id, tabs: [tab] }

    const [loaded] = normaliseWorkspace(JSON.parse(JSON.stringify(stored)))!.tabs

    expect(loaded.job.stocks).toEqual([])
  })
})

describe('whether a solved plan is still current', () => {
  const tab = createTab(blankJob(), 'Joists', profile.id)
  const { settings } = tab.job
  const solved = solvedTab('Joists', settings)

  it('depends on the stock of the job’s profile', () => {
    expect(isTabSolved(solved, profile, settings)).toBe(true)
    expect(isTabStale(solved, profile, settings)).toBe(false)

    // A price or length changed on the profile, or the job now has no profile.
    const dearer = { ...profile, stocks: profile.stocks.map((row, i) => (i === 0 ? { ...row, price: 2 } : row)) }
    expect(isTabSolved(solved, dearer, settings)).toBe(false)
    expect(isTabStale(solved, undefined, settings)).toBe(true)
  })

  it('does not depend on the profile’s name or size, which are no input to the solver', () => {
    expect(isTabSolved(solved, { ...profile, name: 'Renamed', thickness: 70, species: '' }, settings)).toBe(true)
  })

  it('still depends on what is typed into the job', () => {
    const retyped = { ...solved, job: { ...tab.job, parts: tab.job.parts.map((p) => ({ ...p, length: 900 })) } }

    expect(isTabSolved(retyped, profile, settings)).toBe(false)
  })

  it('holds for a plan solved while jobs carried their own stock once a profile supplies that stock', () => {
    const stock = rows()
    const oldJob = { ...blankJob(), stocks: stock }
    const oldTab = createTab(oldJob, 'Joists')
    const oldSolved = { ...oldTab, price: result, solvedJob: oldJob, solvedKey: jobKey(oldJob) }

    // Loaded: the job no longer carries stock, so the plan is out of date, though
    // it is kept for looking at, along with the stock it was computed from.
    const loaded = normaliseWorkspace(JSON.parse(JSON.stringify({ activeTabId: oldTab.id, tabs: [oldSolved] })))!
    const [old] = loaded.tabs
    expect(isTabSolved(old, undefined, loaded.settings)).toBe(false)
    expect(isTabStale(old, undefined, loaded.settings)).toBe(true)
    expect(old.solvedJob?.stocks.map((row) => row.id)).toEqual(stock.map((row) => row.id))

    // Selecting a profile with exactly that stock makes it current again.
    const supplier = createTimberProfile({ name: 'Old stock', stocks: stock })
    expect(isTabSolved({ ...old, profileId: supplier.id }, supplier, loaded.settings)).toBe(true)
  })
})

describe('the setup every job in a project shares', () => {
  const setup = (kerf: number): JobSettings => ({ ...defaultSettings(), kerf })
  const reload = (workspace: unknown) => normaliseWorkspace(JSON.parse(JSON.stringify(workspace)))!

  it('is the workspace’s, and every job carries a copy of it', () => {
    const first = createTab(blankJob(), 'Joists', profile.id)
    const second = createTab(blankJob(), 'Deck', profile.id)

    const workspace = normaliseWorkspace({
      activeTabId: second.id,
      tabs: [first, second],
      settings: setup(4),
    })

    expect(workspace?.settings).toEqual(setup(4))
    expect(workspace?.tabs.map((tab) => tab.job.settings.kerf)).toEqual([4, 4])
  })

  it('is taken from the job that was open in a workspace saved before it was shared', () => {
    // Each job carried its own setup then. The one that was open gives the project its setup.
    const open = createTab({ ...blankJob(), settings: setup(5) }, 'Open')
    const other = createTab({ ...blankJob(), settings: setup(7) }, 'Other')
    const stored = { tabs: [other, open] }

    const workspace = normaliseWorkspace({ ...stored, activeTabId: open.id })

    expect(workspace?.settings).toEqual(setup(5))
    expect(workspace?.tabs.map((tab) => tab.job.settings.kerf)).toEqual([5, 5])
    // It is the job that was open, not simply the first one.
    expect(normaliseWorkspace({ ...stored, activeTabId: other.id })?.settings).toEqual(setup(7))
  })

  it('comes from the first job that can be read when the open one cannot', () => {
    const open = { id: 'tab_a', name: 'Broken', job: { parts: [] } }
    const readable = createTab({ ...blankJob(), settings: setup(6) }, 'Readable')

    expect(normaliseWorkspace({ activeTabId: 'tab_a', tabs: [open, readable] })?.settings).toEqual(
      setup(6),
    )
  })

  it('falls back to the jobs, and fills in a field that cannot be read', () => {
    const readable = createTab({ ...blankJob(), settings: setup(6) }, 'Readable')
    const savedWith = (settings: unknown) =>
      normaliseWorkspace({ activeTabId: readable.id, tabs: [readable], settings })?.settings

    // A setup that is no object at all was not saved; the open job's is taken instead.
    expect(savedWith('wide')).toEqual(setup(6))
    expect(savedWith({ kerf: 'wide' })).toEqual(setup(3))
  })

  it('is kept through a save and reload', () => {
    const tab = createTab(blankJob(), 'Joists', profile.id)
    const workspace = withSettings({ tabs: [tab], activeTabId: tab.id, settings: tab.job.settings }, setup(4))

    const reloaded = reload(workspace)

    expect(reloaded.settings).toEqual(setup(4))
    expect(reloaded.tabs.map((item) => item.job.settings.kerf)).toEqual([4])
  })

  it('changing it makes every solved job stale, and keeps each plan to look at', () => {
    const workspace = {
      tabs: [solvedTab('Joists', setup(3)), solvedTab('Deck', setup(3))],
      activeTabId: '',
      settings: setup(3),
    }
    workspace.activeTabId = workspace.tabs[0].id
    expect(workspace.tabs.map((tab) => isTabSolved(tab, profile, workspace.settings))).toEqual([true, true])

    const changed = withSettings(workspace, setup(4))

    expect(changed.tabs.map((tab) => isTabStale(tab, profile, changed.settings))).toEqual([true, true])
    // The plans are still there, cut as they were.
    expect(changed.tabs.map((tab) => tab.solvedJob?.settings.kerf)).toEqual([3, 3])

    // And they are still stale after a reload, rather than being dropped.
    const reloaded = reload(changed)
    expect(reloaded.tabs.map((tab) => isTabStale(tab, profile, reloaded.settings))).toEqual([true, true])
    expect(reloaded.tabs.map((tab) => tab.price !== null)).toEqual([true, true])
  })

  it('reaches a job that started with another setup', () => {
    // A new job starts with the defaults; in a project it cuts with the project’s setup.
    const tabs = tabsWithSettings([createTab(blankJob(), 'New')], setup(4))

    expect(tabs[0].job.settings.kerf).toBe(4)
    // What already cuts with the setup is left as it is.
    expect(tabsWithSettings(tabs, setup(4))).toBe(tabs)
  })
})
