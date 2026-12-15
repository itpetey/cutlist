import { afterEach, describe, expect, it, vi } from 'vitest'
import { blankWorkspace, type Project } from './projects'
import type { TimberProfile } from './timberProfiles'
import {
  RemoteError,
  createHttpApi,
  createSyncEngine,
  emptySyncState,
  normaliseSyncState,
  type ConflictInfo,
  type Kind,
  type LocalDoc,
  type LocalSnapshot,
  type RemoteApi,
  type RemoteDoc,
  type RemoteState,
  type SyncEngine,
  type SyncState,
  type SyncStatus,
} from './remote'

const project = (id: string, name = id, createdAt = 1): Project => ({
  id,
  name,
  workspace: blankWorkspace(),
  createdAt,
  updatedAt: createdAt,
})

const profile = (id: string, name = id, createdAt = 1): TimberProfile => ({
  id,
  name,
  thickness: 90,
  width: 45,
  species: 'Pine MGP10',
  stocks: [],
  createdAt,
  updatedAt: createdAt,
})

/** An in-memory server with the same optimistic-concurrency rules as the real one. */
function fakeServer() {
  const records: Record<Kind, Map<string, RemoteDoc>> = {
    projects: new Map(),
    timberProfiles: new Map(),
  }
  const calls: string[] = []
  let offline = false
  const down = () => new RemoteError(0, 'network', 'The server could not be reached.')

  const api: RemoteApi = {
    async health() {
      if (offline) throw down()
      return { available: true }
    },
    async state(): Promise<RemoteState> {
      if (offline) throw down()
      return { projects: [...records.projects.values()], timberProfiles: [...records.timberProfiles.values()] }
    },
    async put(kind, doc, precondition) {
      calls.push(`PUT ${kind}:${doc.id} ${JSON.stringify(precondition)}`)
      if (offline) throw down()
      const current = records[kind].get(doc.id)
      if (precondition.ifNoneMatch && current) {
        throw new RemoteError(412, 'precondition-failed', 'exists', current)
      }
      if (precondition.ifMatch !== undefined && (!current || current.revision !== precondition.ifMatch)) {
        throw new RemoteError(412, 'precondition-failed', 'stale', current ?? null)
      }
      const record = { ...doc, revision: current ? current.revision + 1 : 1 }
      records[kind].set(doc.id, record)
      return record
    },
    async remove(kind, id) {
      calls.push(`DELETE ${kind}:${id}`)
      records[kind].delete(id)
    },
  }

  return {
    api,
    calls,
    setOffline: (value: boolean) => {
      offline = value
    },
    seed: (kind: Kind, doc: LocalDoc, revision = 1) => {
      records[kind].set(doc.id, { ...doc, revision })
    },
    state: (): RemoteState => ({
      projects: [...records.projects.values()],
      timberProfiles: [...records.timberProfiles.values()],
    }),
  }
}

interface Harness {
  engine: SyncEngine
  local: LocalSnapshot
  saved: () => SyncState
  statuses: () => SyncStatus[]
  conflicts: () => ConflictInfo[]
}

interface HarnessOptions {
  server?: ReturnType<typeof fakeServer>
  state?: SyncState
  retryDelaysMs?: number[]
  /** Wraps the fake server's API, e.g. to fail a request. */
  wrapApi?: (api: RemoteApi) => RemoteApi
  /** Runs after the server's state has been read, as if the user typed meanwhile. */
  afterState?: () => void
  isPlaceholder?: (kind: Kind, doc: LocalDoc) => boolean
}

const engines: SyncEngine[] = []

afterEach(() => {
  for (const engine of engines.splice(0)) engine.dispose()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function harness(options: HarnessOptions = {}): Harness {
  const server = options.server ?? fakeServer()
  const local: LocalSnapshot = { projects: [], timberProfiles: [] }
  let saved: SyncState = structuredClone(options.state ?? emptySyncState())
  const statuses: SyncStatus[] = []
  const conflicts: ConflictInfo[] = []
  let baseApi: RemoteApi = server.api
  if (options.afterState) {
    const state = baseApi.state
    baseApi = {
      ...baseApi,
      async state() {
        const remote = await state()
        options.afterState!()
        return remote
      },
    }
  }
  const api = options.wrapApi ? options.wrapApi(baseApi) : baseApi

  const engine = createSyncEngine({
    api,
    getLocal: () => local,
    loadState: () => saved,
    saveState: (state) => {
      saved = structuredClone(state)
    },
    normalise: (snapshot) => snapshot,
    onStatus: (status) => statuses.push(status),
    // The app replaces its state with what it is handed.
    onReconciled: (snapshot) => {
      local.projects = snapshot.projects
      local.timberProfiles = snapshot.timberProfiles
    },
    onConflict: (info) => conflicts.push(info),
    makeRecovery: (kind, doc, name) =>
      kind === 'projects'
        ? { ...(doc as Project), id: `${doc.id}-recovered`, name, createdAt: 2 }
        : { ...(doc as TimberProfile), id: `${doc.id}-recovered`, name },
    isPlaceholder: options.isPlaceholder,
    flushDelayMs: 0,
    retryDelaysMs: options.retryDelaysMs ?? [5],
  })
  engines.push(engine)

  return {
    engine,
    local,
    saved: () => saved,
    statuses: () => statuses,
    conflicts: () => conflicts,
  }
}

const last = <T,>(items: T[]): T => items[items.length - 1]
const names = (docs: LocalDoc[]) => docs.map((doc) => doc.name).sort()
const withState = (patch: {
  projects?: { upsert?: string[]; delete?: string[]; revisions?: Record<string, number> }
  timberProfiles?: { upsert?: string[]; delete?: string[]; revisions?: Record<string, number> }
}): SyncState => {
  const state = emptySyncState()
  for (const kind of ['projects', 'timberProfiles'] as Kind[]) {
    const entry = patch[kind]
    if (!entry) continue
    state.pending[kind] = { upsert: entry.upsert ?? [], delete: entry.delete ?? [] }
    state.revisions[kind] = entry.revisions ?? {}
  }
  return state
}

describe('start-up reconcile', () => {
  it('pushes what only the browser has and adopts what only the server has', async () => {
    const server = fakeServer()
    server.seed('projects', project('s1', 'From server', 0))
    server.seed('timberProfiles', profile('ls1', 'Server size'))
    const h = harness({ server })
    h.local.projects = [project('b1', 'From browser', 1)]
    h.local.timberProfiles = [profile('lb1', 'Browser size')]

    await h.engine.start()

    expect(server.calls).toEqual([
      'PUT projects:b1 {"ifNoneMatch":true}',
      'PUT timberProfiles:lb1 {"ifNoneMatch":true}',
    ])
    expect(names(server.state().projects)).toEqual(['From browser', 'From server'])
    expect(names(server.state().timberProfiles)).toEqual(['Browser size', 'Server size'])
    // Merged and ordered by creation time.
    expect(h.local.projects.map((p) => p.id)).toEqual(['s1', 'b1'])
    expect(h.local.timberProfiles.map((p) => p.id)).toEqual(['lb1', 'ls1'])
    expect(last(h.statuses())).toMatchObject({ mode: 'server', pending: 0, busy: false, warning: null })
    expect(h.saved().revisions.projects).toEqual({ b1: 1, s1: 1 })
  })

  it('leaves records alone that both sides already agree on', async () => {
    const server = fakeServer()
    const doc = project('p1', 'Same')
    server.seed('projects', doc)
    const h = harness({ server, state: withState({ projects: { revisions: { p1: 1 } } }) })
    h.local.projects = [doc]

    await h.engine.start()

    expect(server.calls).toEqual([])
    expect(h.local.projects.map((p) => p.id)).toEqual(['p1'])
    expect(h.saved().pending.projects.upsert).toEqual([])
  })

  it('ignores localChanged until the first start has settled', async () => {
    const server = fakeServer()
    const h = harness({ server })
    h.local.projects = [project('p1')]
    h.engine.localChanged()
    expect(h.saved().pending.projects.upsert).toEqual([])

    await h.engine.start()

    expect(server.calls).toEqual(['PUT projects:p1 {"ifNoneMatch":true}'])
  })

  it('pushes edits made while offline with the revision the browser last saw', async () => {
    const server = fakeServer()
    server.seed('projects', project('p1', 'Old'))
    const h = harness({ server, state: withState({ projects: { upsert: ['p1'], revisions: { p1: 1 } } }) })
    h.local.projects = [project('p1', 'Edited offline')]

    await h.engine.start()

    expect(server.calls).toEqual(['PUT projects:p1 {"ifMatch":1}'])
    expect(server.state().projects[0]).toMatchObject({ name: 'Edited offline', revision: 2 })
    expect(h.saved().pending.projects.upsert).toEqual([])
    expect(h.saved().revisions.projects.p1).toBe(2)
  })

  it('sends a delete queued while offline', async () => {
    const server = fakeServer()
    server.seed('projects', project('p1'))
    const h = harness({ server, state: withState({ projects: { delete: ['p1'], revisions: { p1: 1 } } }) })
    h.local.projects = [project('p2')]

    await h.engine.start()

    expect(server.calls).toContain('DELETE projects:p1')
    expect(server.state().projects.map((p) => p.id)).toEqual(['p2'])
    expect(h.saved().pending.projects.delete).toEqual([])
    expect(h.saved().revisions.projects).toEqual({ p2: 1 })
  })

  it('keeps a conflicting local copy as a recovered record instead of losing it', async () => {
    const server = fakeServer()
    server.seed('projects', project('p1', 'Edited elsewhere'), 2)
    const h = harness({ server, state: withState({ projects: { upsert: ['p1'], revisions: { p1: 1 } } }) })
    h.local.projects = [project('p1', 'Edited here')]

    await h.engine.start()

    expect(server.calls).toEqual([
      'PUT projects:p1 {"ifMatch":1}',
      'PUT projects:p1-recovered {"ifNoneMatch":true}',
    ])
    expect(names(server.state().projects)).toEqual(['Edited elsewhere', 'Edited here (recovered)'])
    expect(names(h.local.projects)).toEqual(['Edited elsewhere', 'Edited here (recovered)'])
    expect(h.conflicts()).toEqual([
      { kind: 'projects', name: 'Edited here', recoveryName: 'Edited here (recovered)' },
    ])
    expect(h.saved().pending.projects.upsert).toEqual([])
    expect(h.saved().revisions.projects).toEqual({ p1: 2, 'p1-recovered': 1 })
  })

  it('recovers timber profiles the same way', async () => {
    const server = fakeServer()
    server.seed('timberProfiles', profile('l1', 'Newer profile'), 3)
    const h = harness({
      server,
      state: withState({ timberProfiles: { upsert: ['l1'], revisions: { l1: 2 } } }),
    })
    h.local.timberProfiles = [profile('l1', 'My profile')]

    await h.engine.start()

    expect(h.conflicts()).toEqual([
      { kind: 'timberProfiles', name: 'My profile', recoveryName: 'My profile (recovered)' },
    ])
    expect(names(h.local.timberProfiles)).toEqual(['My profile (recovered)', 'Newer profile'])
  })

  it('gives a second recovery a distinct name', async () => {
    const server = fakeServer()
    server.seed('projects', project('p1', 'Plan'), 2)
    server.seed('projects', project('r1', 'Plan (recovered)'), 1)
    const h = harness({ server, state: withState({ projects: { upsert: ['p1'], revisions: { p1: 1 } } }) })
    h.local.projects = [project('p1', 'Plan')]

    await h.engine.start()

    expect(h.conflicts()[0].recoveryName).toBe('Plan (recovered) 2')
  })

  it('lets the untouched starter project of a first visit give way to the server’s projects', async () => {
    const server = fakeServer()
    server.seed('projects', project('real', 'Real work'))
    const starter = project('starter', 'Project 1')
    const h = harness({ server, isPlaceholder: (_kind, doc) => doc.name === 'Project 1' })
    h.local.projects = [starter]

    await h.engine.start()

    expect(server.calls).toEqual([])
    expect(h.local.projects.map((p) => p.id)).toEqual(['real'])
    expect(server.state().projects.map((p) => p.id)).toEqual(['real'])
  })

  it('uploads the starter project once it has been edited', async () => {
    const server = fakeServer()
    server.seed('projects', project('real', 'Real work'))
    const h = harness({ server, isPlaceholder: (_kind, doc) => doc.name === 'Project 1' })
    h.local.projects = [project('starter', 'Project 1', 1), project('mine', 'Started here')]

    await h.engine.start()

    expect(server.calls).toEqual(['PUT projects:starter {"ifNoneMatch":true}', 'PUT projects:mine {"ifNoneMatch":true}'])
    expect(h.local.projects.map((p) => p.id)).toEqual(['mine', 'real', 'starter'])
  })

  it('uploads the starter project if it was edited before the sync ran', async () => {
    const server = fakeServer()
    server.seed('projects', project('real', 'Real work'))
    const starter = project('starter', 'Project 1')
    const h = harness({
      server,
      isPlaceholder: (_kind, doc) => doc.name === 'Project 1',
      afterState: () => {
        // The user starts typing into the starter job while the request is running.
        h.local.projects = [{ ...starter, name: 'Kitchen' }]
      },
    })
    h.local.projects = [starter]

    await h.engine.start()

    expect(server.calls).toEqual(['PUT projects:starter {"ifNoneMatch":true}'])
    expect(h.local.projects.map((p) => p.name)).toEqual(['Real work', 'Kitchen'])
    expect(server.state().projects.map((p) => p.name).sort()).toEqual(['Kitchen', 'Real work'])
  })

  it('keeps a starter project the user starts editing while the sync is sending', async () => {
    const server = fakeServer()
    server.seed('projects', project('real', 'Real work'))
    server.seed('projects', project('gone', 'Deleted offline'))
    const starter = project('starter', 'Project 1')
    const h = harness({
      server,
      state: withState({ projects: { delete: ['gone'], revisions: { gone: 1 } } }),
      isPlaceholder: (_kind, doc) => doc.name === 'Project 1',
      wrapApi: (api) => {
        const remove = api.remove
        return {
          ...api,
          remove: async (...args: Parameters<RemoteApi['remove']>) => {
            const result = await remove(...args)
            // The user starts typing into the starter job while the delete is in flight.
            h.local.projects = [{ ...starter, name: 'Kitchen' }]
            return result
          },
        }
      },
    })
    h.local.projects = [starter]

    await h.engine.start()

    expect(server.calls).toEqual(['DELETE projects:gone'])
    expect(h.local.projects.map((p) => p.name)).toEqual(['Real work', 'Kitchen'])
    // Too late for this pass; it is queued and goes out with the next flush.
    expect(h.saved().pending.projects.upsert).toEqual(['starter'])

    await h.engine.flush()

    expect(server.calls[1]).toBe('PUT projects:starter {"ifNoneMatch":true}')
    expect(server.state().projects.map((p) => p.name).sort()).toEqual(['Kitchen', 'Real work'])
  })

  it('honours a deletion made while the reconcile request was in flight', async () => {
    const server = fakeServer()
    const p1 = project('p1')
    const p2 = project('p2')
    server.seed('projects', p1)
    server.seed('projects', p2)
    const h = harness({
      server,
      state: withState({ projects: { revisions: { p1: 1, p2: 1 } } }),
      afterState: () => {
        // The user deletes p1 while the request is running.
        h.local.projects = [p2]
      },
    })
    h.local.projects = [p1, p2]

    await h.engine.start()

    expect(server.calls).toEqual(['DELETE projects:p1'])
    expect(h.local.projects.map((p) => p.id)).toEqual(['p2'])
    expect(h.saved().revisions.projects).toEqual({ p2: 1 })
  })

  it('honours a deletion made while another record was being pushed', async () => {
    const server = fakeServer()
    const p1 = project('p1', 'Synced')
    server.seed('projects', p1)
    server.seed('projects', project('p2', 'Synced'))
    const h = harness({
      server,
      state: withState({ projects: { upsert: ['p2'], revisions: { p1: 1, p2: 1 } } }),
      wrapApi: (api) => {
        const put = api.put
        return {
          ...api,
          put: async (...args: Parameters<RemoteApi['put']>) => {
            const record = await put(...args)
            // The user deletes p1 while p2 is uploading.
            h.local.projects = h.local.projects.slice(1)
            return record
          },
        }
      },
    })
    h.local.projects = [p1, project('p2', 'Edited offline')]

    await h.engine.start()

    expect(server.calls).toEqual(['PUT projects:p2 {"ifMatch":1}'])
    expect(h.local.projects.map((p) => p.id)).toEqual(['p2'])
    expect(h.saved().pending.projects.delete).toEqual(['p1'])

    await h.engine.flush()

    expect(server.calls[1]).toBe('DELETE projects:p1')
    expect(server.state().projects.map((p) => p.id)).toEqual(['p2'])
  })

  it('forgets a new record that was deleted again before its push could be retried', async () => {
    const server = fakeServer()
    const h = harness({
      server,
      wrapApi: (api) => ({
        ...api,
        put: async () => {
          // The push fails, and the user removes the record meanwhile.
          h.local.projects = []
          throw new RemoteError(0, 'network', 'connection reset')
        },
      }),
    })
    h.local.projects = [project('p1')]

    await h.engine.start()

    expect(h.local.projects).toEqual([])
    expect(h.saved().pending.projects.upsert).toEqual([])
  })

  it('recognises a push whose reply was lost without sending anything', async () => {
    const server = fakeServer()
    const doc = project('p1', 'Copy project')
    // The push landed before the page went away, stored with the server's own
    // field order; only its reply never arrived, so the record is still queued.
    server.seed('projects', { id: doc.id, name: doc.name, createdAt: 1, updatedAt: 1, workspace: doc.workspace }, 1)
    const h = harness({ server, state: withState({ projects: { upsert: ['p1'] } }) })
    h.local.projects = [doc]

    await h.engine.start()

    expect(server.calls).toEqual([])
    expect(h.conflicts()).toEqual([])
    expect(h.local.projects.map((p) => p.name)).toEqual(['Copy project'])
    expect(h.saved().revisions.projects.p1).toBe(1)
    expect(h.saved().pending.projects.upsert).toEqual([])
  })

  it('accepts a 412 that reports this very document instead of recovering', async () => {
    // Same situation, but discovered during a flush, where the server's state
    // is not at hand: the retry is answered with 412 and the current record.
    const server = fakeServer()
    const h = harness({ server })
    h.local.projects = [project('p1')]
    await h.engine.start()
    server.calls.length = 0

    const edited = project('p1', 'Edited', 2)
    server.seed('projects', edited, 2)
    h.local.projects = [edited]
    h.engine.localChanged()
    await h.engine.flush()

    expect(server.calls).toEqual(['PUT projects:p1 {"ifMatch":1}'])
    expect(h.conflicts()).toEqual([])
    expect(h.saved().revisions.projects.p1).toBe(2)
    expect(h.saved().pending.projects.upsert).toEqual([])
  })

  it('keeps every local record when the server drops out half way through', async () => {
    const server = fakeServer()
    const h = harness({
      server,
      wrapApi: (api) => {
        const put = api.put
        let puts = 0
        return {
          ...api,
          put: async (...args: Parameters<RemoteApi['put']>) => {
            if (++puts === 2) throw new RemoteError(0, 'network', 'connection reset')
            return put(...args)
          },
        }
      },
    })
    h.local.projects = [project('p1'), project('p2'), project('p3')]

    await h.engine.start()

    expect(h.local.projects.map((p) => p.id)).toEqual(['p1', 'p2', 'p3'])
    expect(last(h.statuses())).toMatchObject({ mode: 'local' })
    expect(last(h.statuses()).warning).toContain('could not be reached')
    // The records that were not pushed stay queued.
    expect(h.saved().pending.projects.upsert).toEqual(['p2', 'p3'])
  })

  it('keeps an edit made while the reconcile request was in flight', async () => {
    const server = fakeServer()
    const synced = project('p1', 'Synced')
    server.seed('projects', synced)
    const h = harness({
      server,
      state: withState({ projects: { revisions: { p1: 1 } } }),
      afterState: () => {
        // The user types while the request is running.
        h.local.projects = [project('p1', 'Typed during sync', 5)]
      },
    })
    h.local.projects = [synced]

    await h.engine.start()

    // The edit is noticed before the merge and pushed with the revision guard.
    expect(h.local.projects.map((p) => p.name)).toEqual(['Typed during sync'])
    expect(server.calls).toEqual(['PUT projects:p1 {"ifMatch":1}'])
    expect(names(server.state().projects)).toEqual(['Typed during sync'])
    expect(h.saved().pending.projects.upsert).toEqual([])
  })

  it('keeps an edit made while another record was being pushed', async () => {
    const server = fakeServer()
    const p1 = project('p1', 'Synced')
    server.seed('projects', p1)
    server.seed('projects', project('p2', 'Synced'))
    const h = harness({
      server,
      state: withState({ projects: { upsert: ['p2'], revisions: { p1: 1, p2: 1 } } }),
      wrapApi: (api) => {
        const put = api.put
        return {
          ...api,
          put: async (...args: Parameters<RemoteApi['put']>) => {
            const record = await put(...args)
            // The user types into the other project while p2 is uploading.
            h.local.projects = [project('p1', 'Typed during push', 5), h.local.projects[1]]
            return record
          },
        }
      },
    })
    h.local.projects = [p1, project('p2', 'Edited offline')]

    await h.engine.start()

    expect(server.calls).toEqual(['PUT projects:p2 {"ifMatch":1}'])
    // Ordered by creation time, so the older project stays first.
    expect(h.local.projects.map((p) => p.name)).toEqual(['Edited offline', 'Typed during push'])
    expect(h.saved().pending.projects.upsert).toEqual(['p1'])

    await h.engine.flush()

    expect(server.calls[1]).toBe('PUT projects:p1 {"ifMatch":1}')
    expect(names(server.state().projects)).toEqual(['Edited offline', 'Typed during push'])
  })
})

describe('while the server is unavailable', () => {
  it('stays in local mode and leaves the browser state alone', async () => {
    const server = fakeServer()
    server.setOffline(true)
    const h = harness({ server, retryDelaysMs: [60_000] })
    h.local.projects = [project('p1')]

    await h.engine.start()

    expect(last(h.statuses())).toMatchObject({ mode: 'local', busy: false })
    expect(server.calls).toEqual([])
    expect(h.local.projects.map((p) => p.id)).toEqual(['p1'])
  })

  it('queues changes made offline and pushes them once the server is back', async () => {
    vi.useFakeTimers()
    const server = fakeServer()
    server.setOffline(true)
    const h = harness({ server, retryDelaysMs: [50] })
    h.local.projects = [project('p1')]
    await h.engine.start()

    h.local.projects = [project('p1', 'Edited offline'), project('p2')]
    h.engine.localChanged()
    expect(h.saved().pending.projects.upsert).toEqual(['p1', 'p2'])
    await h.engine.flush()
    expect(server.calls).toEqual([])

    server.setOffline(false)
    await vi.advanceTimersByTimeAsync(60)

    expect(server.calls).toEqual([
      'PUT projects:p1 {"ifNoneMatch":true}',
      'PUT projects:p2 {"ifNoneMatch":true}',
    ])
    expect(h.saved().pending.projects.upsert).toEqual([])
    expect(last(h.statuses())).toMatchObject({ mode: 'server', pending: 0, warning: null })
  })
})

describe('after start-up', () => {
  async function online() {
    const server = fakeServer()
    const h = harness({ server })
    h.local.projects = [project('p1'), project('p2')]
    h.local.timberProfiles = [profile('l1')]
    await h.engine.start()
    server.calls.length = 0
    return { server, h }
  }

  it('does not report busy when there is nothing to push', async () => {
    const { server, h } = await online()
    const before = h.statuses().length

    h.engine.localChanged()
    await h.engine.flush()

    expect(h.statuses().slice(before).some((status) => status.busy)).toBe(false)
    expect(server.calls).toEqual([])
  })

  it('pushes only the records that changed, with a revision guard', async () => {
    const { server, h } = await online()
    h.local.projects = [project('p1', 'Renamed'), h.local.projects[1]]
    h.engine.localChanged()

    expect(h.saved().pending.projects.upsert).toEqual(['p1'])
    await h.engine.flush()

    expect(server.calls).toEqual(['PUT projects:p1 {"ifMatch":1}'])
    expect(h.saved().pending.projects.upsert).toEqual([])
    expect(h.saved().revisions.projects.p1).toBe(2)
    expect(last(h.statuses()).pending).toBe(0)
  })

  it('sends a delete when a synced record is removed', async () => {
    const { server, h } = await online()
    h.local.projects = [h.local.projects[0]]
    h.local.timberProfiles = []
    h.engine.localChanged()

    expect(h.saved().pending.projects.delete).toEqual(['p2'])
    expect(h.saved().pending.timberProfiles.delete).toEqual(['l1'])
    await h.engine.flush()

    expect(server.calls).toEqual(['DELETE projects:p2', 'DELETE timberProfiles:l1'])
    expect(server.state().projects.map((p) => p.id)).toEqual(['p1'])
    expect(server.state().timberProfiles).toEqual([])
    expect(h.saved().revisions.projects).toEqual({ p1: 1 })
  })

  it('does not resurrect a record that was created and deleted before syncing', async () => {
    const { server, h } = await online()
    h.local.projects = [...h.local.projects, project('p3')]
    h.engine.localChanged()
    h.local.projects = h.local.projects.slice(0, 2)
    h.engine.localChanged()
    await h.engine.flush()

    expect(server.calls).toEqual([])
    expect(h.saved().pending.projects).toEqual({ upsert: [], delete: [] })
  })

  it('keeps the local copy as a recovery when a flush hits a conflict', async () => {
    const { server, h } = await online()
    server.seed('projects', project('p2', 'Changed elsewhere'), 4)

    h.local.projects = [h.local.projects[0], project('p2', 'Changed here')]
    h.engine.localChanged()
    await h.engine.flush()

    expect(names(server.state().projects)).toEqual(['Changed elsewhere', 'Changed here (recovered)', 'p1'])
    expect(names(h.local.projects)).toEqual(['Changed elsewhere', 'Changed here (recovered)', 'p1'])
    expect(h.saved().revisions.projects.p2).toBe(4)
    expect(h.saved().pending.projects.upsert).toEqual([])
  })

  it('drops a record the server refuses for good, and says so', async () => {
    const server = fakeServer()
    const h = harness({
      server,
      wrapApi: (api) => {
        const put = api.put
        return {
          ...api,
          put: async (...args: Parameters<RemoteApi['put']>) => {
            if (args[1].name === 'Broken') {
              throw new RemoteError(400, 'bad-request', 'A project needs a workspace with at least one job tab.')
            }
            return put(...args)
          },
        }
      },
    })
    h.local.projects = [project('p1')]
    await h.engine.start()
    server.calls.length = 0

    h.local.projects = [project('p1', 'Broken'), project('p9', 'Fine')]
    h.engine.localChanged()
    await h.engine.flush()

    expect(last(h.statuses())).toMatchObject({ mode: 'server', pending: 0 })
    expect(last(h.statuses()).warning).toBe(
      'The server refused “Broken”: A project needs a workspace with at least one job tab.',
    )
    expect(server.state().projects.map((p) => p.id)).toContain('p9')
    expect(h.local.projects.map((p) => p.name)).toContain('Broken')
  })

  it('keeps a record queued when the server is only at capacity', async () => {
    const server = fakeServer()
    const h = harness({
      server,
      retryDelaysMs: [60_000],
      wrapApi: (api) => ({
        ...api,
        put: async (...args: Parameters<RemoteApi['put']>) => {
          if (args[1].id === 'p3') {
            throw new RemoteError(409, 'limit-reached', 'The server keeps at most 100 projects.')
          }
          return api.put(...args)
        },
      }),
    })
    h.local.projects = [project('p1')]
    await h.engine.start()
    server.calls.length = 0

    h.local.projects = [...h.local.projects, project('p3')]
    h.engine.localChanged()
    await h.engine.flush()

    expect(last(h.statuses()).warning).toContain('at most 100 projects')
    expect(h.saved().pending.projects.upsert).toEqual(['p3'])
  })
})

describe('sync state', () => {
  it('repairs a stored state', () => {
    const state = normaliseSyncState({
      pending: { projects: { upsert: ['a', 'b', 3, 'c'], delete: ['c', 'd'] } },
      revisions: { projects: { a: 2, b: 'x', c: 0, d: 1.5, e: 3 } },
    })
    expect(state.pending.projects).toEqual({ upsert: ['a', 'b'], delete: ['c', 'd'] })
    expect(state.revisions.projects).toEqual({ a: 2, e: 3 })
    expect(state.pending.timberProfiles).toEqual({ upsert: [], delete: [] })
  })

  it('reads state saved while profiles were still stock profiles', () => {
    // An app that predates timber profiles kept their queue under the old name.
    const state = normaliseSyncState({
      pending: {
        projects: { upsert: ['a'] },
        stockProfiles: { upsert: ['l1'], delete: ['l2'] },
      },
      revisions: { stockProfiles: { l1: 2 } },
    })

    expect(state.pending.projects.upsert).toEqual(['a'])
    expect(state.pending.timberProfiles).toEqual({ upsert: ['l1'], delete: ['l2'] })
    expect(state.revisions.timberProfiles).toEqual({ l1: 2 })

    // The current name wins when a save holds both.
    const both = normaliseSyncState({
      pending: { timberProfiles: { upsert: ['new'] }, stockProfiles: { upsert: ['old'] } },
    })
    expect(both.pending.timberProfiles.upsert).toEqual(['new'])
  })

  it('starts empty for anything unreadable', () => {
    expect(normaliseSyncState(null)).toEqual(emptySyncState())
    expect(normaliseSyncState('nope')).toEqual(emptySyncState())
    expect(normaliseSyncState({ pending: 'x' })).toEqual(emptySyncState())
  })
})

describe('http api', () => {
  it('sends the precondition headers the server expects', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), init: init ?? {} })
        return new Response(JSON.stringify({ id: 'x', revision: 1 }), { status: 200 })
      }),
    )
    const api = createHttpApi()

    await api.put('projects', project('p1'), { ifMatch: 3 })
    await api.put('timberProfiles', profile('l1'), { ifNoneMatch: true })
    await api.remove('projects', 'p 1')
    await api.health()

    expect(calls[0]).toMatchObject({
      url: '/api/projects/p1',
      init: { method: 'PUT', headers: { 'If-Match': '"3"', 'Content-Type': 'application/json' } },
    })
    expect(calls[1]).toMatchObject({
      url: '/api/timber-profiles/l1',
      init: { method: 'PUT', headers: { 'If-None-Match': '*' } },
    })
    expect(calls[2]).toMatchObject({ url: '/api/projects/p%201', init: { method: 'DELETE' } })
    expect(calls[3]).toMatchObject({ url: '/api/health' })
    expect(calls).toHaveLength(4)
  })

  it('refuses a record that is too large without asking the server', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const api = createHttpApi()

    const huge = profile('l1', 'x'.repeat(16 * 1024 * 1024))

    await expect(api.put('timberProfiles', huge, { ifNoneMatch: true })).rejects.toMatchObject({
      status: 413,
      transient: false,
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('turns network failures and error replies into RemoteError', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockRejectedValueOnce(new TypeError('fetch failed'))
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              error: 'precondition-failed',
              message: 'stale',
              current: { id: 'p1', revision: 2 },
            }),
            { status: 412 },
          ),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 })),
    )
    const api = createHttpApi()

    await expect(api.health()).rejects.toMatchObject({ status: 0, transient: true, message: 'fetch failed' })

    const failure: unknown = await api.put('projects', project('p1'), { ifMatch: 1 }).catch((error) => error)
    expect(failure).toBeInstanceOf(RemoteError)
    expect(failure).toMatchObject({ status: 412, transient: false, code: 'precondition-failed' })
    expect((failure as RemoteError).current).toMatchObject({ id: 'p1', revision: 2 })

    await expect(api.remove('projects', 'p1')).resolves.toBeUndefined()
  })
})
