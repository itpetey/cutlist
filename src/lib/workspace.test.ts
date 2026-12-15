import { describe, expect, it } from 'vitest'
import { blankJob, jobKey, newStock, type StockRow } from './job'
import type { SolveResult } from './solverTypes'
import { createTimberProfile, type TimberProfile } from './timberProfiles'
import {
  createTab,
  effectiveJob,
  isTabStale,
  isTabSolved,
  newJobName,
  normaliseWorkspace,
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

    expect(effectiveJob(tab, profile)).toEqual({ ...tab.job, stocks: profile.stocks })
    expect(effectiveJob(tab, undefined).stocks).toEqual([])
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
  const tab = createTab(blankJob(), 'Joists', profile.id)
  const job = effectiveJob(tab, profile)
  const solved = { ...tab, price: result, solvedJob: job, solvedKey: jobKey(job) }

  it('depends on the stock of the job’s profile', () => {
    expect(isTabSolved(solved, profile)).toBe(true)
    expect(isTabStale(solved, profile)).toBe(false)

    // A price or length changed on the profile, or the job now has no profile.
    const dearer = { ...profile, stocks: profile.stocks.map((row, i) => (i === 0 ? { ...row, price: 2 } : row)) }
    expect(isTabSolved(solved, dearer)).toBe(false)
    expect(isTabStale(solved, undefined)).toBe(true)
  })

  it('does not depend on the profile’s name or size, which are no input to the solver', () => {
    expect(isTabSolved(solved, { ...profile, name: 'Renamed', thickness: 70, species: '' })).toBe(true)
  })

  it('still depends on what is typed into the job', () => {
    const retyped = { ...solved, job: { ...tab.job, settings: { ...tab.job.settings, kerf: 4 } } }

    expect(isTabSolved(retyped, profile)).toBe(false)
  })

  it('holds for a plan solved while jobs carried their own stock once a profile supplies that stock', () => {
    const stock = rows()
    const oldJob = { ...blankJob(), stocks: stock }
    const oldTab = createTab(oldJob, 'Joists')
    const oldSolved = { ...oldTab, price: result, solvedJob: oldJob, solvedKey: jobKey(oldJob) }

    // Loaded: the job no longer carries stock, so the plan is out of date, though
    // it is kept for looking at, along with the stock it was computed from.
    const [loaded] = normaliseWorkspace(JSON.parse(JSON.stringify({ activeTabId: oldTab.id, tabs: [oldSolved] })))!.tabs
    expect(isTabSolved(loaded)).toBe(false)
    expect(isTabStale(loaded)).toBe(true)
    expect(loaded.solvedJob?.stocks.map((row) => row.id)).toEqual(stock.map((row) => row.id))

    // Selecting a profile with exactly that stock makes it current again.
    const supplier = createTimberProfile({ name: 'Old stock', stocks: stock })
    expect(isTabSolved({ ...loaded, profileId: supplier.id }, supplier)).toBe(true)
  })
})
