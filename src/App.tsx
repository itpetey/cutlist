import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Navigate, Route, Routes, useNavigate } from 'react-router'
import { AppFooter } from './components/AppFooter'
import { AppHeader } from './components/AppHeader'
import { InputPanel } from './components/InputPanel'
import { NewJobDialog } from './components/NewJobDialog'
import { ProjectsDialog } from './components/ProjectsDialog'
import { Results } from './components/Results'
import { TimberProfilesPage } from './components/TimberProfilesPage'
import { WorkspaceTabs } from './components/WorkspaceTabs'
import { BoltIcon, ChevronDownIcon, FolderIcon, StopIcon } from './components/icons'
import { blankJob, buildSolverInput, jobKey, uid, type Job } from './lib/job'
import type { Objective, SolveResult, SolverInput, SolverWorkerReply } from './lib/solverTypes'
import {
  blankWorkspace,
  cloneWorkspaceForProject,
  createProject,
  loadProjects,
  nextProjectName,
  normaliseLibrary,
  hasSavedProjects,
  projectSummaries,
  saveProjects,
  uniqueProjectName,
  type Project,
  type ProjectLibrary,
} from './lib/projects'
import {
  createHttpApi,
  createSyncEngine,
  loadSyncState,
  saveSyncState,
  type SyncEngine,
  type SyncStatus,
} from './lib/remote'
import {
  cleanTimberProfileFields,
  createTimberProfile,
  loadTimberProfiles,
  normaliseTimberProfiles,
  profileJobCounts,
  saveTimberProfiles,
  timberProfileSummaries,
  uniqueTimberProfileName,
  type TimberProfile,
  type TimberProfileFields,
} from './lib/timberProfiles'
import {
  cloneJob,
  copyName,
  createTab,
  effectiveJob,
  isTabSolved,
  isTabStale,
  newJobName,
  MAX_TAB_NAME,
  type JobTab,
  type Workspace,
} from './lib/workspace'

interface WorkerHandle {
  cancel: () => void
}

interface SolveItem {
  id: string
  job: Job
}

function runSolve(input: SolverInput, register: (handle: WorkerHandle) => void): Promise<SolveResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./lib/solver.worker.ts', import.meta.url), {
      type: 'module',
    })
    let settled = false
    const settle = (): boolean => {
      if (settled) return false
      settled = true
      worker.terminate()
      return true
    }
    register({
      cancel: () => {
        if (settled) return
        settled = true
        worker.terminate()
        reject(new Error('Search cancelled.'))
      },
    })
    worker.onmessage = (event: MessageEvent<SolverWorkerReply>) => {
      if (!settle()) return
      if (event.data.ok) resolve(event.data.result)
      else reject(new Error(event.data.error))
    }
    worker.onerror = (event) => {
      if (!settle()) return
      reject(new Error(event.message || 'The solver worker failed to start.'))
    }
    worker.postMessage(input)
  })
}

function hasSomethingToCut(job: Job): boolean {
  return (
    job.parts.some((p) => p.qty > 0 && p.length > 0) &&
    job.stocks.some((s) => s.length > 0 && s.price >= 0 && (s.qty === null || s.qty > 0))
  )
}

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason ?? 'Unknown error')
}

/**
 * What the user typed into a project, without solve results. Used to tell the
 * untouched starter project of a first visit apart from real work: until the
 * user types something into it, it gives way to the server's projects instead
 * of being uploaded next to them.
 */
function inputsFingerprint(project: Project): string {
  return JSON.stringify([
    project.name,
    project.workspace.activeTabId,
    project.workspace.tabs.map((tab) => [tab.id, tab.name, tab.profileId, tab.job]),
  ])
}

export function App() {
  const navigate = useNavigate()
  const initialRef = useRef<{
    library: ProjectLibrary
    profiles: TimberProfile[]
    /** Serialised projects on a first visit, while the user has typed nothing into them. */
    starter: Map<string, string> | null
  } | null>(null)
  if (!initialRef.current) {
    const library = loadProjects()
    initialRef.current = {
      library,
      profiles: loadTimberProfiles(),
      // Without a saved library this is the auto-created blank project. Until
      // its inputs are edited or it is synced, it gives way to the projects
      // already on the server.
      starter: hasSavedProjects()
        ? null
        : new Map(library.projects.map((project) => [project.id, inputsFingerprint(project)])),
    }
  }

  const [library, setLibrary] = useState<ProjectLibrary>(initialRef.current.library)
  const [profiles, setProfiles] = useState<TimberProfile[]>(initialRef.current.profiles)
  const [solvingIds, setSolvingIds] = useState<Set<string>>(new Set())
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [projectsOpen, setProjectsOpen] = useState(false)
  const [newJobOpen, setNewJobOpen] = useState(false)
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null)
  const [storageWarning, setStorageWarning] = useState<string | null>(null)
  const [sync, setSync] = useState<SyncStatus>({
    mode: 'checking',
    busy: false,
    pending: 0,
    syncedAt: null,
    warning: null,
  })
  const [syncNotice, setSyncNotice] = useState<string | null>(null)

  const workersRef = useRef<Set<WorkerHandle>>(new Set())
  const runTokenRef = useRef(0)
  const startedRef = useRef(false)

  // The sync engine reads these between renders, so they track state as it renders.
  const libraryRef = useRef(library)
  libraryRef.current = library
  const profilesRef = useRef(profiles)
  profilesRef.current = profiles

  const engineRef = useRef<SyncEngine | null>(null)
  if (!engineRef.current) {
    // The untouched starter of a first visit, if any, until the first sync settles it.
    const starterState = { untouched: initialRef.current.starter }
    const adopt = (snapshot: { projects: Project[]; timberProfiles: TimberProfile[] }) => {
      // Whatever happened to the starter, it is settled now and must not be dropped later.
      starterState.untouched = null
      // Update the refs first: the engine may read them for its very next step.
      const activeProjectId = snapshot.projects.some(
        (project) => project.id === libraryRef.current.activeProjectId,
      )
        ? libraryRef.current.activeProjectId
        : (snapshot.projects[0]?.id ?? '')
      libraryRef.current = { activeProjectId, projects: snapshot.projects }
      profilesRef.current = snapshot.timberProfiles
      setLibrary(libraryRef.current)
      setProfiles(snapshot.timberProfiles)
    }
    engineRef.current = createSyncEngine({
      api: createHttpApi(),
      getLocal: () => ({ projects: libraryRef.current.projects, timberProfiles: profilesRef.current }),
      loadState: loadSyncState,
      saveState: saveSyncState,
      normalise: (snapshot) => ({
        projects:
          normaliseLibrary({
            activeProjectId: snapshot.projects[0]?.id ?? '',
            projects: snapshot.projects,
          })?.projects ?? snapshot.projects,
        timberProfiles: normaliseTimberProfiles(snapshot.timberProfiles) ?? [],
      }),
      isPlaceholder: (kind, doc) => {
        const untouched = starterState.untouched
        return (
          kind === 'projects' &&
          untouched !== null &&
          'workspace' in doc &&
          untouched.get(doc.id) === inputsFingerprint(doc)
        )
      },
      onStatus: setSync,
      onReconciled: adopt,
      onConflict: ({ name, recoveryName }) =>
        setSyncNotice(
          `“${name}” was changed elsewhere since it was last loaded here. Your copy was kept as “${recoveryName}”.`,
        ),
      makeRecovery: (_kind, doc, name) =>
        'workspace' in doc
          ? createProject(name, cloneWorkspaceForProject(doc.workspace))
          : createTimberProfile({ ...doc, name }),
    })
  }
  const engine = engineRef.current

  const activeProject =
    library.projects.find((project) => project.id === library.activeProjectId) ??
    library.projects[0]
  const workspace = activeProject?.workspace
  const tabs = workspace?.tabs ?? []
  const activeTabId = workspace?.activeTabId ?? ''
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0]

  const anySolving = solvingIds.size > 0
  const activeSolving = activeTab ? solvingIds.has(activeTab.id) : false
  const activeError = activeTab ? (errors[activeTab.id] ?? null) : null

  // A job is solved, and judged current, with the stock of its profile.
  const profileById = useMemo(
    () => Object.fromEntries(profiles.map((profile) => [profile.id, profile])),
    [profiles],
  )
  const profileOf = useCallback(
    (tab: JobTab) => (tab.profileId ? profileById[tab.profileId] : undefined),
    [profileById],
  )
  const jobOf = useCallback((tab: JobTab) => effectiveJob(tab, profileOf(tab)), [profileOf])
  const activeStale = activeTab ? isTabStale(activeTab, profileOf(activeTab)) : false

  const runnableCount = useMemo(
    () =>
      tabs.filter(
        (tab) => hasSomethingToCut(jobOf(tab)) && (!isTabSolved(tab, profileOf(tab)) || !!errors[tab.id]),
      ).length,
    [tabs, errors, jobOf, profileOf],
  )

  const summaries = useMemo(
    () => projectSummaries(library, (tab) => isTabSolved(tab, profileOf(tab))),
    [library, profileOf],
  )

  /**
   * All workspace mutations go through this helper so the active project's
   * tabs are always the single source of truth for the library.
   */
  const updateActiveWorkspace = useCallback(
    (updater: (workspace: Workspace) => Workspace) => {
      setLibrary((prev) => {
        const index = prev.projects.findIndex(
          (project) => project.id === prev.activeProjectId,
        )
        if (index < 0) return prev
        const project = prev.projects[index]
        const nextWorkspace = updater(project.workspace)
        if (nextWorkspace === project.workspace) return prev
        const projects = prev.projects.slice()
        projects[index] = {
          ...project,
          workspace: nextWorkspace,
          updatedAt: Date.now(),
        }
        return { ...prev, projects }
      })
    },
    [],
  )

  const setTabs = useCallback(
    (updater: (tabs: JobTab[]) => JobTab[]) => {
      updateActiveWorkspace((current) => {
        const nextTabs = updater(current.tabs)
        // Updaters map over the tabs, so one that matched nothing still returns
        // a new array. That is not an edit: it must not mark the project changed.
        const unchanged =
          nextTabs.length === current.tabs.length &&
          nextTabs.every((tab, index) => tab === current.tabs[index])
        return unchanged ? current : { ...current, tabs: nextTabs }
      })
    },
    [updateActiveWorkspace],
  )

  const setActiveTabId = useCallback(
    (id: string) => {
      updateActiveWorkspace((current) =>
        current.activeTabId === id ? current : { ...current, activeTabId: id },
      )
    },
    [updateActiveWorkspace],
  )

  const persist = useCallback(
    (libraryToSave: ProjectLibrary, profilesToSave: TimberProfile[]) => {
      const status = saveProjects(libraryToSave)
      saveTimberProfiles(profilesToSave)
      if (status !== 'failed') setLastSavedAt(Date.now())
      setStorageWarning(
        status === 'full'
          ? null
          : status === 'slim'
            ? 'Browser storage is full. All jobs and tabs were saved, but solved plans may not be restored after a restart.'
            : 'Browser storage is unavailable or full. The latest changes could not be saved.',
      )
      engineRef.current?.localChanged()
    },
    [],
  )

  const cancelAll = useCallback(() => {
    runTokenRef.current += 1
    for (const handle of workersRef.current) handle.cancel()
    workersRef.current.clear()
    setSolvingIds(new Set())
  }, [])

  const startRun = useCallback(() => {
    const token = ++runTokenRef.current
    for (const handle of workersRef.current) handle.cancel()
    workersRef.current.clear()
    setSolvingIds(new Set())
    return token
  }, [])

  const solveOne = useCallback(
    async (item: SolveItem, token: number): Promise<boolean> => {
      if (token !== runTokenRef.current) return false

      setErrors((prev) => {
        if (!(item.id in prev)) return prev
        const next = { ...prev }
        delete next[item.id]
        return next
      })
      setSolvingIds((prev) => {
        const next = new Set(prev)
        next.add(item.id)
        return next
      })

      const register = (handle: WorkerHandle) => workersRef.current.add(handle)
      const [priceSettled, wasteSettled] = await Promise.allSettled([
        runSolve(buildSolverInput(item.job, 'price'), register),
        runSolve(buildSolverInput(item.job, 'waste'), register),
      ])

      if (token !== runTokenRef.current) return false

      const price = priceSettled.status === 'fulfilled' ? priceSettled.value : null
      const waste = wasteSettled.status === 'fulfilled' ? wasteSettled.value : null

      const removeSolving = () => {
        setSolvingIds((prev) => {
          const next = new Set(prev)
          next.delete(item.id)
          return next
        })
      }

      if (!price && !waste) {
        const reason =
          priceSettled.status === 'rejected'
            ? priceSettled.reason
            : wasteSettled.status === 'rejected'
              ? wasteSettled.reason
              : null
        setErrors((prev) => ({ ...prev, [item.id]: errorMessage(reason) }))
        removeSolving()
        return false
      }

      const failures: string[] = []
      if (priceSettled.status === 'rejected') {
        failures.push(`Cheapest plan failed: ${errorMessage(priceSettled.reason)}`)
      }
      if (wasteSettled.status === 'rejected') {
        failures.push(`Least-waste plan failed: ${errorMessage(wasteSettled.reason)}`)
      }
      if (failures.length > 0) {
        setErrors((prev) => ({ ...prev, [item.id]: failures.join(' ') }))
      }

      setTabs((prev) =>
        prev.map((tab) => {
          if (tab.id !== item.id) return tab
          let view = tab.view
          if (view === 'price' && !price) view = 'waste'
          if (view === 'waste' && !waste) view = 'price'
          return {
            ...tab,
            price,
            waste,
            solvedJob: item.job,
            solvedKey: jobKey(item.job),
            view,
          }
        }),
      )
      removeSolving()
      return true
    },
    [setTabs],
  )

  const runSingle = useCallback(
    async (tabId: string, targetJob: Job, scrollToResults: boolean) => {
      const token = startRun()

      if (!hasSomethingToCut(targetJob)) {
        setTabs((prev) =>
          prev.map((tab) =>
            tab.id === tabId
              ? { ...tab, price: null, waste: null, solvedJob: null, solvedKey: null }
              : tab,
          ),
        )
        setErrors((prev) => {
          if (!(tabId in prev)) return prev
          const next = { ...prev }
          delete next[tabId]
          return next
        })
        return
      }

      const ok = await solveOne({ id: tabId, job: targetJob }, token)
      if (!ok || token !== runTokenRef.current) return

      if (scrollToResults && window.matchMedia('(max-width: 1040px)').matches) {
        window.requestAnimationFrame(() => {
          document.querySelector('.results')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        })
      }
    },
    [startRun, solveOne, setTabs],
  )

  const solveAll = useCallback(async () => {
    if (solvingIds.size > 0) {
      cancelAll()
      return
    }

    const todo: SolveItem[] = tabs
      .filter(
        (tab) => hasSomethingToCut(jobOf(tab)) && (!isTabSolved(tab, profileOf(tab)) || !!errors[tab.id]),
      )
      .map((tab) => ({ id: tab.id, job: jobOf(tab) }))
    if (todo.length === 0) return

    const token = startRun()
    setSolvingIds(new Set(todo.map((item) => item.id)))

    let cursor = 0
    const cores =
      typeof navigator !== 'undefined' && navigator.hardwareConcurrency
        ? navigator.hardwareConcurrency
        : 4
    const concurrency = Math.max(1, Math.min(2, Math.floor(cores / 2)))

    const runner = async () => {
      while (cursor < todo.length) {
        if (token !== runTokenRef.current) return
        const item = todo[cursor++]
        await solveOne(item, token)
      }
    }

    await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, () => runner()))
    if (token === runTokenRef.current) setSolvingIds(new Set())
  }, [tabs, errors, solvingIds, startRun, solveOne, cancelAll, jobOf, profileOf])

  useEffect(() => {
    if (startedRef.current) return
    startedRef.current = true
    const initialLibrary = initialRef.current?.library
    if (!initialLibrary) return
    const project =
      initialLibrary.projects.find((candidate) => candidate.id === initialLibrary.activeProjectId) ??
      initialLibrary.projects[0]
    if (!project) return
    const tab =
      project.workspace.tabs.find((candidate) => candidate.id === project.workspace.activeTabId) ??
      project.workspace.tabs[0]
    if (!tab || isTabSolved(tab, profileOf(tab))) return
    if (hasSomethingToCut(jobOf(tab))) void runSingle(tab.id, jobOf(tab), false)
  }, [runSingle, jobOf, profileOf])

  useEffect(() => {
    const timer = window.setTimeout(() => persist(libraryRef.current, profilesRef.current), 300)
    return () => window.clearTimeout(timer)
  }, [library, profiles, persist])

  // Check for the server once, and again whenever the network comes back.
  useEffect(() => {
    if (!engine) return
    void engine.start()
    const backOnline = () => void engine.start()
    window.addEventListener('online', backOnline)
    return () => window.removeEventListener('online', backOnline)
  }, [engine])

  useEffect(() => {
    const save = () => {
      persist(libraryRef.current, profilesRef.current)
      void engineRef.current?.flush()
    }
    window.addEventListener('beforeunload', save)
    window.addEventListener('pagehide', save)
    return () => {
      window.removeEventListener('beforeunload', save)
      window.removeEventListener('pagehide', save)
    }
  }, [persist])

  const updateActiveJob = (next: Job) => {
    if (!activeTab) return
    setTabs((prev) => prev.map((tab) => (tab.id === activeTab.id ? { ...tab, job: next } : tab)))
  }

  const setActiveView = (view: Objective) => {
    if (!activeTab) return
    setTabs((prev) => prev.map((tab) => (tab.id === activeTab.id ? { ...tab, view } : tab)))
  }

  const setActiveProfile = (id: string | null) => {
    if (!activeTab) return
    setTabs((prev) => prev.map((tab) => (tab.id === activeTab.id ? { ...tab, profileId: id } : tab)))
  }

  const openNewJob = () => setNewJobOpen(true)

  /** Names a new job after the profile it selects; the dialog offers it to be edited. */
  const suggestJobName = useCallback(
    (profileName: string | null) => newJobName(tabs, profileName),
    [tabs],
  )

  const addTab = (profileId: string | null, name: string) => {
    const tab = createTab(blankJob(), name, profileId)
    setTabs((prev) => [...prev, tab])
    setActiveTabId(tab.id)
    setNewJobOpen(false)
  }

  const manageProfiles = () => {
    setNewJobOpen(false)
    navigate('/timber-profiles')
  }

  const duplicateActive = () => {
    if (!activeTab) return
    const job = cloneJob(activeTab.job)
    const tab: JobTab = {
      ...activeTab,
      id: uid('tab'),
      name: copyName(tabs, activeTab.name),
      job,
      price: activeTab.price,
      waste: activeTab.waste,
      solvedJob: activeTab.solvedJob ? cloneJob(activeTab.solvedJob) : null,
      solvedKey: activeTab.solvedKey,
    }
    setTabs((prev) => [...prev, tab])
    setActiveTabId(tab.id)
  }

  const closeTab = (id: string) => {
    if (tabs.length <= 1) return
    if (solvingIds.has(id)) cancelAll()
    const index = tabs.findIndex((tab) => tab.id === id)
    if (index < 0) return
    const next = tabs.filter((tab) => tab.id !== id)
    setTabs((prev) => prev.filter((tab) => tab.id !== id))
    setErrors((prev) => {
      if (!(id in prev)) return prev
      const copy = { ...prev }
      delete copy[id]
      return copy
    })
    if (id === activeTabId) {
      const neighbour = next[Math.min(index, next.length - 1)]
      setActiveTabId(neighbour.id)
    }
  }

  const renameTab = (id: string, name: string) => {
    const trimmed = name.trim().slice(0, MAX_TAB_NAME)
    if (!trimmed) return
    setTabs((prev) => prev.map((tab) => (tab.id === id ? { ...tab, name: trimmed } : tab)))
  }

  const openProject = (id: string) => {
    setProjectsOpen(false)
    if (id === library.activeProjectId) return
    cancelAll()
    setLibrary((prev) =>
      prev.projects.some((project) => project.id === id)
        ? { ...prev, activeProjectId: id }
        : prev,
    )
  }

  const newProject = () => {
    cancelAll()
    setLibrary((prev) => {
      const project = createProject(nextProjectName(prev.projects), blankWorkspace())
      return {
        activeProjectId: project.id,
        projects: [...prev.projects, project],
      }
    })
    setProjectsOpen(false)
  }

  const saveAsProject = (name: string) => {
    cancelAll()
    setLibrary((prev) => {
      const source = prev.projects.find((project) => project.id === prev.activeProjectId)
      if (!source) return prev
      const project = createProject(
        uniqueProjectName(prev.projects, name),
        cloneWorkspaceForProject(source.workspace),
      )
      return {
        activeProjectId: project.id,
        projects: [...prev.projects, project],
      }
    })
    setProjectsOpen(false)
  }

  const renameProject = (id: string, name: string) => {
    const trimmed = name.trim().slice(0, 80)
    if (!trimmed) return
    setLibrary((prev) => ({
      ...prev,
      projects: prev.projects.map((project) =>
        project.id === id
          ? { ...project, name: uniqueProjectName(prev.projects, trimmed, id), updatedAt: Date.now() }
          : project,
      ),
    }))
  }

  const deleteProject = (id: string) => {
    if (library.projects.length <= 1) return
    const project = library.projects.find((candidate) => candidate.id === id)
    if (!project) return
    const count = project.workspace.tabs.length
    if (
      !window.confirm(
        `Delete “${project.name}” and its ${count} job tab${count === 1 ? '' : 's'}?`,
      )
    ) {
      return
    }
    if (id === library.activeProjectId) cancelAll()
    setLibrary((prev) => {
      if (prev.projects.length <= 1) return prev
      const index = prev.projects.findIndex((candidate) => candidate.id === id)
      if (index < 0) return prev
      const projects = prev.projects.filter((candidate) => candidate.id !== id)
      const activeProjectId =
        prev.activeProjectId === id
          ? projects[Math.min(index, projects.length - 1)].id
          : prev.activeProjectId
      return { activeProjectId, projects }
    })
    if (id === library.activeProjectId) setProjectsOpen(false)
  }

  const saveNow = useCallback(() => {
    persist(libraryRef.current, profilesRef.current)
    void engineRef.current?.flush()
  }, [persist])

  const createProfile = (fields: TimberProfileFields) => {
    setProfiles((prev) => [
      ...prev,
      createTimberProfile({ ...fields, name: uniqueTimberProfileName(prev, fields.name) }),
    ])
  }

  const updateProfile = (id: string, fields: TimberProfileFields) => {
    setProfiles((prev) =>
      prev.map((profile) =>
        profile.id === id
          ? {
              ...profile,
              ...cleanTimberProfileFields({
                ...fields,
                name: uniqueTimberProfileName(prev, fields.name, id),
              }),
              updatedAt: Date.now(),
            }
          : profile,
      ),
    )
  }

  /**
   * The jobs that selected the profile keep its id, so their panel can say the
   * profile is gone and offer another. Nulling it here would re-save every
   * such project for the sake of a label.
   */
  const deleteProfile = (id: string) => {
    const profile = profiles.find((candidate) => candidate.id === id)
    if (!profile) return
    const used = profileJobCounts(library).get(id) ?? 0
    const consequence =
      used === 0
        ? ''
        : ` Its ${used} job${used === 1 ? '' : 's'} will have no stock until another profile is selected.`
    if (!window.confirm(`Delete the timber profile “${profile.name}”?${consequence}`)) return
    setProfiles((prev) => prev.filter((candidate) => candidate.id !== id))
  }

  const profileSummaries = useMemo(() => timberProfileSummaries(profiles, library), [profiles, library])

  const workspacePage = (
    <>
      <div className="sticky-header">
        <AppHeader
          actions={
            <button
              type="button"
              className={anySolving ? 'primary stop' : 'primary'}
              onClick={() => {
                if (anySolving) cancelAll()
                else if (activeTab) void runSingle(activeTab.id, jobOf(activeTab), true)
              }}
              disabled={!activeTab}
            >
              {anySolving ? (
                <>
                  <StopIcon /> Stop all
                </>
              ) : (
                <>
                  <BoltIcon /> Optimise
                </>
              )}
            </button>
          }
        >
          <button
            type="button"
            className="project-switcher"
            onClick={() => setProjectsOpen(true)}
            aria-label={`Projects: ${activeProject?.name ?? 'Project'}`}
            title="Open projects"
          >
            <FolderIcon />
            <span className="project-switcher-name">
              {activeProject?.name ?? 'Project'}
            </span>
            <span className="project-chevron" aria-hidden="true">
              <ChevronDownIcon />
            </span>
          </button>
        </AppHeader>

        <WorkspaceTabs
          tabs={tabs}
          profileById={profileById}
          activeId={activeTab?.id ?? ''}
          solvingIds={solvingIds}
          errors={errors}
          runnableCount={runnableCount}
          anySolving={anySolving}
          onSelect={setActiveTabId}
          onAdd={openNewJob}
          onClose={closeTab}
          onRename={renameTab}
          onDuplicate={duplicateActive}
          onSolveAll={() => void solveAll()}
          onStop={cancelAll}
        />
      </div>

      {activeTab && (
        <div
          className="app"
          id="job-panel"
          role="tabpanel"
          aria-labelledby={`job-tab-${activeTab.id}`}
        >
          <InputPanel
            job={activeTab.job}
            onChange={updateActiveJob}
            onOptimise={() => void runSingle(activeTab.id, jobOf(activeTab), true)}
            onCancel={cancelAll}
            solving={activeSolving}
            profileId={activeTab.profileId}
            profiles={profileSummaries}
            onProfileChange={setActiveProfile}
          />

          <Results
            price={activeTab.price}
            waste={activeTab.waste}
            job={activeTab.solvedJob ?? jobOf(activeTab)}
            view={activeTab.view}
            onView={setActiveView}
            solving={activeSolving}
            stale={activeStale}
            error={activeError}
            onOptimise={() => void runSingle(activeTab.id, jobOf(activeTab), true)}
          />
        </div>
      )}

      <AppFooter sync={sync} note="Prices in AUD per stock piece." />

      <ProjectsDialog
        open={projectsOpen}
        projects={summaries}
        activeId={library.activeProjectId}
        lastSavedAt={lastSavedAt}
        storageWarning={storageWarning}
        sync={sync}
        syncNotice={syncNotice}
        onClose={() => {
          setProjectsOpen(false)
          setSyncNotice(null)
        }}
        onOpenProject={openProject}
        onNewProject={newProject}
        onSaveAsProject={saveAsProject}
        onRenameProject={renameProject}
        onDeleteProject={deleteProject}
        onSaveNow={saveNow}
      />

      <NewJobDialog
        open={newJobOpen}
        profiles={profileSummaries}
        defaultProfileId={activeTab?.profileId ?? null}
        suggestName={suggestJobName}
        onCreate={addTab}
        onClose={() => setNewJobOpen(false)}
        onManageProfiles={manageProfiles}
      />
    </>
  )

  return (
    <Routes>
      <Route
        path="/timber-profiles"
        element={
          <TimberProfilesPage
            profiles={profileSummaries}
            projectName={activeProject?.name ?? 'Project'}
            lastSavedAt={lastSavedAt}
            storageWarning={storageWarning}
            sync={sync}
            onCreate={createProfile}
            onUpdate={updateProfile}
            onDelete={deleteProfile}
            onSaveNow={saveNow}
          />
        }
      />
      <Route path="/" element={workspacePage} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
