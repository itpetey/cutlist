import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { blankJob, defaultSettings, jobKey } from './job'
import {
  blankWorkspace,
  cloneWorkspaceForProject,
  createProject,
  loadProjects,
  nextProjectName,
  saveProjects,
  uniqueProjectName,
} from './projects'
import { createTab, type JobTab, type Workspace } from './workspace'
import type { SolveResult } from './solverTypes'

let store: Map<string, string>

beforeEach(() => {
  store = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value))
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
    clear: () => store.clear(),
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() {
      return store.size
    },
  } as Storage)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function solvedTab(): JobTab {
  const tab = createTab(blankJob(), 'Job 1')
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
  return {
    ...tab,
    price: result,
    solvedJob: tab.job,
    solvedKey: jobKey(tab.job),
  }
}

describe('project library', () => {
  it('saves and restores projects, their setup and their solved plans', () => {
    const workspace: Workspace = { tabs: [solvedTab()], activeTabId: '', settings: defaultSettings() }
    workspace.activeTabId = workspace.tabs[0].id
    const project = createProject('Site A', workspace)
    expect(saveProjects({ activeProjectId: project.id, projects: [project] })).toBe('full')

    const loaded = loadProjects()
    expect(loaded.projects).toHaveLength(1)
    expect(loaded.projects[0].name).toBe('Site A')
    expect(loaded.activeProjectId).toBe(project.id)
    expect(loaded.projects[0].workspace.settings).toEqual(defaultSettings())
    expect(loaded.projects[0].workspace.tabs[0].price?.mode).toBe('price')
    expect(loaded.projects[0].workspace.tabs[0].solvedKey).toBe(
      jobKey(loaded.projects[0].workspace.tabs[0].job),
    )
  })

  it('starts a first visit on one blank project', () => {
    const loaded = loadProjects()

    expect(loaded.projects).toHaveLength(1)
    const project = loaded.projects[0]
    expect(project.name).toBe('Project 1')
    expect(loaded.activeProjectId).toBe(project.id)
    const [tab] = project.workspace.tabs
    expect(project.workspace.tabs).toHaveLength(1)
    expect(tab.name).toBe('Job 1')
    expect(tab.price).toBeNull()
    // One empty part row: nothing is typed in until the user does it. The job
    // has no stock of its own; that comes with the timber profile it selects.
    expect(tab.job.stocks).toEqual([])
    expect(tab.job.parts.map((part) => [part.label, part.length, part.qty])).toEqual([['', 0, 1]])
    // The project's setup is the default one, and its job cuts with it.
    expect(project.workspace.settings.kerf).toBe(3)
    expect(tab.job.settings).toEqual(project.workspace.settings)
  })

  it('seeds the first project from the legacy single job when there is one', () => {
    localStorage.setItem(
      'cutlist.job.v1',
      JSON.stringify({
        parts: [{ label: 'Rail', length: 900, qty: 2 }],
        stocks: [{ name: 'Pine', length: 2400, price: 9.9, qty: null }],
        settings: { kerf: 4 },
      }),
    )

    const loaded = loadProjects()

    expect(loaded.projects[0].name).toBe('Project 1')
    const [tab] = loaded.projects[0].workspace.tabs
    expect(tab.name).toBe('Job 1')
    expect(tab.job.parts.map((part) => [part.label, part.length, part.qty])).toEqual([['Rail', 900, 2]])
    // The parts and settings are carried over: the old job's setup becomes the
    // project's. Stock now belongs to timber profiles, so the rows of the old
    // job are not.
    expect(tab.job.stocks).toEqual([])
    expect(loaded.projects[0].workspace.settings.kerf).toBe(4)
    expect(tab.job.settings.kerf).toBe(4)
  })

  it('remembers the timber profile each job selects', () => {
    const workspace: Workspace = {
      tabs: [createTab(blankJob(), 'Joists', 'profile_a'), createTab(blankJob(), 'Loose')],
      activeTabId: '',
      settings: defaultSettings(),
    }
    workspace.activeTabId = workspace.tabs[0].id
    const project = createProject('Site A', workspace)
    expect(saveProjects({ activeProjectId: project.id, projects: [project] })).toBe('full')

    const loaded = loadProjects()

    expect(loaded.projects[0].workspace.tabs.map((tab) => tab.profileId)).toEqual(['profile_a', null])
  })

  it('migrates the previous single workspace into Project 1', () => {
    const tab = createTab(blankJob(), 'Carried over')
    const workspace = { tabs: [tab], activeTabId: tab.id }
    localStorage.setItem('cutlist.workspace.v1', JSON.stringify({ version: 1, ...workspace }))

    const loaded = loadProjects()
    expect(loaded.projects[0].name).toBe('Project 1')
    expect(loaded.projects[0].workspace.tabs[0].name).toBe('Carried over')
  })

  it('gives copied projects fresh tab ids but keeps jobs and results', () => {
    const original = blankWorkspace()
    const sourceTab = original.tabs[0]
    const copy = cloneWorkspaceForProject(original)
    expect(copy.tabs).toHaveLength(1)
    expect(copy.tabs[0].id).not.toBe(sourceTab.id)
    expect(copy.activeTabId).toBe(copy.tabs[0].id)
    expect(copy.tabs[0].job).toEqual(sourceTab.job)
    // The copy cuts as the original does, whatever is changed in either afterwards.
    expect(copy.settings).toEqual(original.settings)
  })

  it('generates unique project names', () => {
    const first = createProject('Project 1', blankWorkspace())
    expect(nextProjectName([first])).toBe('Project 2')
    expect(uniqueProjectName([first], 'Project 1')).toBe('Project 1 2')
  })
})
