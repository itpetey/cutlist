import type { Project } from './projects'
import type { TimberProfile } from './timberProfiles'

/**
 * Sync with the Cutlist persistence server.
 *
 * Browser storage stays the first place everything is saved, so the app works
 * exactly as before when the server is absent. When the server answers, this
 * engine reconciles the two at start-up and afterwards pushes every changed
 * project or timber profile, one record per request.
 *
 * Concurrency is optimistic: each record carries a server revision, and an
 * update is sent with `If-Match` for the revision this browser last saw. If
 * the server has moved on, the local copy is kept as a "(recovered)" record
 * instead of either version being lost.
 */

/** The two collections the server stores. Each has its own pending list and revisions. */
export type Kind = 'projects' | 'timberProfiles'

export type LocalDoc = Project | TimberProfile

export interface LocalSnapshot {
  projects: Project[]
  timberProfiles: TimberProfile[]
}

type Docs = Record<Kind, LocalDoc[]>

/** A record as the server stores it: the local document plus its revision. */
export type RemoteDoc = LocalDoc & { revision: number }

export interface RemoteState {
  projects: RemoteDoc[]
  timberProfiles: RemoteDoc[]
}

export interface Precondition {
  /** Update only if the server still has this revision. */
  ifMatch?: number
  /** Create only when the record does not exist yet. */
  ifNoneMatch?: boolean
}

export interface RemoteApi {
  health(): Promise<{ available: boolean }>
  state(): Promise<RemoteState>
  put(kind: Kind, doc: LocalDoc, precondition: Precondition): Promise<RemoteDoc>
  remove(kind: Kind, id: string): Promise<void>
}

export class RemoteError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** The server's current record, for a failed precondition. */
    readonly current: RemoteDoc | null = null,
  ) {
    super(message)
    this.name = 'RemoteError'
  }

  /** True when the request never reached the server, so it is worth trying again. */
  get transient(): boolean {
    return this.status === 0 || this.status === 408 || this.status === 429 || this.status >= 500
  }
}

/** Mirrors the server's limit; anything larger is refused without a request. */
export const MAX_DOCUMENT_BYTES = 16 * 1024 * 1024

const REQUEST_TIMEOUT_MS = 20_000
const FLUSH_DELAY_MS = 400
const RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000]
const PATHS: Record<Kind, string> = { projects: '/projects', timberProfiles: '/timber-profiles' }
const KINDS: Kind[] = ['projects', 'timberProfiles']

function remoteError(error: unknown): RemoteError {
  if (error instanceof RemoteError) return error
  throw error
}

async function request<T>(base: string, path: string, init: RequestInit = {}): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${base}${path}`, {
      ...init,
      headers: { Accept: 'application/json', ...(init.headers as Record<string, string> | undefined) },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    throw new RemoteError(
      0,
      'network',
      error instanceof Error ? error.message : 'The server could not be reached.',
    )
  }

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: string
      message?: string
      current?: RemoteDoc
    } | null
    throw new RemoteError(
      response.status,
      body?.error ?? 'error',
      body?.message ?? `The server answered ${response.status}.`,
      body?.current ?? null,
    )
  }
  return (response.status === 204 ? undefined : await response.json()) as T
}

/** Talks to the server under `base` (same origin by default). */
export function createHttpApi(base = import.meta.env.VITE_API_BASE ?? '/api'): RemoteApi {
  return {
    health: () => request(base, '/health'),
    state: () => request<RemoteState>(base, '/state'),
    put(kind, doc, precondition) {
      const body = JSON.stringify(doc)
      if (body.length > MAX_DOCUMENT_BYTES) {
        return Promise.reject(
          new RemoteError(413, 'too-large', `“${doc.name}” is too large for the server to store.`),
        )
      }
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      if (precondition.ifMatch !== undefined) headers['If-Match'] = `"${precondition.ifMatch}"`
      if (precondition.ifNoneMatch) headers['If-None-Match'] = '*'
      return request<RemoteDoc>(base, `${PATHS[kind]}/${encodeURIComponent(doc.id)}`, {
        method: 'PUT',
        headers,
        body,
      })
    },
    remove(kind, id) {
      return request<void>(base, `${PATHS[kind]}/${encodeURIComponent(id)}`, { method: 'DELETE' })
    },
  }
}

/* -------------------------------------------------------------------- persisted sync state */

export interface PendingChanges {
  /** Records changed here and not yet confirmed by the server. */
  upsert: string[]
  /** Records deleted here while the server has not confirmed the deletion. */
  delete: string[]
}

export interface SyncState {
  pending: Record<Kind, PendingChanges>
  /** Latest server revision this browser has seen, per record. */
  revisions: Record<Kind, Record<string, number>>
}

export const SYNC_STATE_KEY = 'cutlist.sync.v1'

/**
 * What a kind was called in an earlier app, for reading state saved then.
 * Profiles were stock profiles before they took on a timber size.
 */
const FORMER_KINDS: Partial<Record<Kind, string>> = { timberProfiles: 'stockProfiles' }

export function emptySyncState(): SyncState {
  return {
    pending: { projects: { upsert: [], delete: [] }, timberProfiles: { upsert: [], delete: [] } },
    revisions: { projects: {}, timberProfiles: {} },
  }
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

export function normaliseSyncState(input: unknown): SyncState {
  const state = emptySyncState()
  if (!input || typeof input !== 'object') return state
  const raw = input as {
    pending?: Record<string, Partial<PendingChanges> | undefined>
    revisions?: Record<string, Record<string, unknown> | undefined>
  }
  for (const kind of KINDS) {
    const former = FORMER_KINDS[kind]
    const pending = raw.pending?.[kind] ?? (former ? raw.pending?.[former] : undefined)
    if (pending) {
      state.pending[kind].delete = stringList(pending.delete)
      state.pending[kind].upsert = stringList(pending.upsert).filter(
        (id) => !state.pending[kind].delete.includes(id),
      )
    }
    const revisions = raw.revisions?.[kind] ?? (former ? raw.revisions?.[former] : undefined)
    if (revisions && typeof revisions === 'object') {
      for (const [id, revision] of Object.entries(revisions)) {
        if (typeof revision === 'number' && Number.isInteger(revision) && revision >= 1) {
          state.revisions[kind][id] = revision
        }
      }
    }
  }
  return state
}

export function loadSyncState(): SyncState {
  if (typeof localStorage === 'undefined') return emptySyncState()
  try {
    const raw = localStorage.getItem(SYNC_STATE_KEY)
    return raw ? normaliseSyncState(JSON.parse(raw)) : emptySyncState()
  } catch {
    return emptySyncState()
  }
}

export function saveSyncState(state: SyncState): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(SYNC_STATE_KEY, JSON.stringify(state))
  } catch {
    // The library save reports storage problems; anything unsynced is pushed again next time.
  }
}

/* -------------------------------------------------------------------- engine */

export interface SyncStatus {
  /** `checking` until the server has answered once, then `server` or `local`. */
  mode: 'checking' | 'server' | 'local'
  busy: boolean
  pending: number
  syncedAt: number | null
  warning: string | null
}

export interface ConflictInfo {
  kind: Kind
  name: string
  recoveryName: string
}

export interface SyncEngineOptions {
  api: RemoteApi
  getLocal: () => LocalSnapshot
  loadState: () => SyncState
  saveState: (state: SyncState) => void
  /** Repairs a merged snapshot before it replaces the app state. */
  normalise: (snapshot: LocalSnapshot) => LocalSnapshot
  onStatus: (status: SyncStatus) => void
  /** The server's version must replace what the app holds for these records. */
  onReconciled: (snapshot: LocalSnapshot) => void
  onConflict: (info: ConflictInfo) => void
  /** Builds the copy that keeps a local record the server would not take. */
  makeRecovery: (kind: Kind, doc: LocalDoc, name: string) => LocalDoc
  /**
   * A record that only stands in for an empty library, such as the blank
   * project a first visit starts with. When the server already has records of
   * that kind and the browser holds nothing else, these give way to the
   * server's instead of being uploaded.
   */
  isPlaceholder?: (kind: Kind, doc: LocalDoc) => boolean
  flushDelayMs?: number
  retryDelaysMs?: number[]
}

export interface SyncEngine {
  /** Checks for the server and, when it answers, reconciles with it. Safe to call again. */
  start(): Promise<void>
  /** Records what changed since the last successful push and schedules a flush. */
  localChanged(): void
  /** Pushes pending changes now. */
  flush(): Promise<void>
  dispose(): void
}

/** The kind decides the record type; the sync code itself treats them alike. */
function sortByCreatedAt(docs: LocalDoc[]): LocalDoc[] {
  return docs
    .map((doc, index) => ({ doc, index }))
    .sort(
      (a, b) =>
        a.doc.createdAt - b.doc.createdAt || a.doc.id.localeCompare(b.doc.id) || a.index - b.index,
    )
    .map((entry) => entry.doc)
}

/** JSON with object keys sorted, so two documents compare by content rather than by key order. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, (item as Record<string, unknown>)[key]]))
      : item,
  )
}

/**
 * True when the server already holds exactly this document. A push whose
 * reply was lost (a reload mid-request, say) lands like a conflict, but it
 * is really the same write arriving twice.
 */
function sameDocument(local: LocalDoc, server: RemoteDoc): boolean {
  const { revision, ...document } = server
  return canonical(document) === canonical(local)
}

function uniqueName(names: Set<string>, base: string): string {
  if (!names.has(base)) return base
  let n = 2
  while (names.has(`${base} ${n}`)) n++
  return `${base} ${n}`
}

type PushOutcome =
  | { kind: 'pushed'; record: RemoteDoc }
  | { kind: 'conflict'; server: RemoteDoc; recovery: RemoteDoc }

export function createSyncEngine(options: SyncEngineOptions): SyncEngine {
  const state = options.loadState()
  const flushDelay = options.flushDelayMs ?? FLUSH_DELAY_MS
  const retryDelays = options.retryDelaysMs ?? RETRY_DELAYS_MS

  /** Serialised document as the server last confirmed it, per kind and id. */
  const pushed = new Map<Kind, Map<string, string>>()
  for (const kind of KINDS) pushed.set(kind, new Map())
  const serialised = new WeakMap<object, string>()

  const key = (kind: Kind, id: string): string => `${kind}:${id}`

  function countPending(): number {
    return KINDS.reduce(
      (total, kind) => total + state.pending[kind].upsert.length + state.pending[kind].delete.length,
      0,
    )
  }

  let status: SyncStatus = {
    mode: 'checking',
    busy: false,
    pending: countPending(),
    syncedAt: null,
    warning: null,
  }
  let flushTimer: ReturnType<typeof setTimeout> | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let retryAttempt = 0
  let inflight: Promise<void> | null = null
  let startQueued = false
  let flushQueued = false
  /** Set once the first start has settled; until then it is not known what is unsynced. */
  let started = false

  function emit(patch: Partial<SyncStatus>): void {
    status = { ...status, ...patch }
    options.onStatus(status)
  }

  function serialise(doc: LocalDoc): string {
    let text = serialised.get(doc)
    if (text === undefined) {
      text = JSON.stringify(doc)
      serialised.set(doc, text)
    }
    return text
  }

  function queueUpsert(kind: Kind, id: string): boolean {
    const pending = state.pending[kind]
    if (pending.delete.includes(id) || pending.upsert.includes(id)) return false
    pending.upsert.push(id)
    return true
  }

  function queueDelete(kind: Kind, id: string): boolean {
    const pending = state.pending[kind]
    pending.upsert = pending.upsert.filter((item) => item !== id)
    if (pending.delete.includes(id)) return false
    pending.delete.push(id)
    return true
  }

  function clearPending(kind: Kind, id: string): void {
    const pending = state.pending[kind]
    pending.upsert = pending.upsert.filter((item) => item !== id)
    pending.delete = pending.delete.filter((item) => item !== id)
  }

  /** The server now holds `record`; this browser has seen its revision. */
  function confirm(kind: Kind, record: RemoteDoc): void {
    state.revisions[kind][record.id] = record.revision
    clearPending(kind, record.id)
  }

  function forget(kind: Kind, id: string): void {
    clearPending(kind, id)
    delete state.revisions[kind][id]
  }

  function persist(): void {
    options.saveState(state)
  }

  function scheduleRetry(): void {
    if (retryTimer || countPending() === 0) return
    const delay = retryDelays[Math.min(retryAttempt, retryDelays.length - 1)]
    retryAttempt += 1
    retryTimer = setTimeout(() => {
      retryTimer = null
      void start()
    }, delay)
  }

  function cancelRetry(): void {
    if (retryTimer) clearTimeout(retryTimer)
    retryTimer = null
  }

  function scheduleFlush(): void {
    if (flushTimer) clearTimeout(flushTimer)
    flushTimer = setTimeout(() => {
      flushTimer = null
      void flush()
    }, flushDelay)
  }

  /**
   * Reports a failed request. Transient failures keep the pending list and
   * switch to local mode until the server is back; a refusal that can never
   * succeed drops the record so it is not retried forever.
   */
  function fail(error: RemoteError, kind?: Kind, doc?: LocalDoc): void {
    if (error.transient) {
      emit({
        mode: 'local',
        warning:
          'The Cutlist server could not be reached. Changes are kept in this browser and sync when it is back.',
      })
      scheduleRetry()
      return
    }
    // A capacity limit (409) clears on its own once something is deleted.
    if (kind && doc && error.status !== 409) clearPending(kind, doc.id)
    emit({
      warning: doc
        ? `The server refused “${doc.name}”: ${error.message}`
        : `The server refused a change: ${error.message}`,
    })
  }

  function preconditionFor(kind: Kind, id: string): Precondition {
    const revision = state.revisions[kind][id]
    return revision === undefined ? { ifNoneMatch: true } : { ifMatch: revision }
  }

  async function pushDoc(kind: Kind, doc: LocalDoc, names: Set<string>): Promise<PushOutcome> {
    let record: RemoteDoc
    try {
      record = await options.api.put(kind, doc, preconditionFor(kind, doc.id))
    } catch (error) {
      const failure = remoteError(error)
      if (failure.status === 412 && failure.current) {
        if (sameDocument(doc, failure.current)) {
          confirm(kind, failure.current)
          pushed.get(kind)!.set(doc.id, serialise(doc))
          return { kind: 'pushed', record: failure.current }
        }
        return resolveConflict(kind, doc, failure.current, names)
      }
      throw failure
    }
    confirm(kind, record)
    pushed.get(kind)!.set(doc.id, serialise(doc))
    return { kind: 'pushed', record }
  }

  /** Keeps the local copy as a new record and adopts the server's version. */
  async function resolveConflict(
    kind: Kind,
    doc: LocalDoc,
    server: RemoteDoc,
    names: Set<string>,
  ): Promise<PushOutcome> {
    const recoveryName = uniqueName(names, `${doc.name} (recovered)`.slice(0, 80))
    names.add(recoveryName)
    const recovery = options.makeRecovery(kind, doc, recoveryName)
    const record = await options.api.put(kind, recovery, { ifNoneMatch: true })
    confirm(kind, server)
    confirm(kind, record)
    pushed.get(kind)!.set(recovery.id, serialise(recovery))
    options.onConflict({ kind, name: doc.name, recoveryName })
    return { kind: 'conflict', server, recovery: record }
  }

  async function removeDoc(kind: Kind, id: string): Promise<void> {
    try {
      await options.api.remove(kind, id)
    } catch (error) {
      const failure = remoteError(error)
      // A record that is already gone is as good as deleted.
      if (failure.transient) throw failure
      if (failure.status !== 404) fail(failure)
    }
    forget(kind, id)
  }

  /** After `normalise` the app holds these objects, so remember them as pushed. */
  function rememberNormalised(kind: Kind, docs: LocalDoc[], confirmed: ReadonlySet<string>): void {
    const known = pushed.get(kind)!
    for (const doc of docs) if (confirmed.has(key(kind, doc.id))) known.set(doc.id, serialise(doc))
  }

  /**
   * Pulls the server's records, pushes what this browser changed, and hands
   * over the merged snapshot. The final pass re-reads the app so that edits
   * made while the sync was running are kept and pushed next time.
   */
  async function reconcile(): Promise<void> {
    const localAtStart = options.getLocal()
    // Local documents before the request, to spot edits made while it was in flight.
    const before = new Map<Kind, Map<string, string>>()
    for (const kind of KINDS) {
      before.set(kind, new Map(localAtStart[kind].map((doc) => [doc.id, serialise(doc)])))
    }

    let remote: RemoteState
    try {
      remote = await options.api.state()
    } catch (error) {
      fail(remoteError(error))
      return
    }

    const local = options.getLocal()
    const merged: Docs = { projects: [], timberProfiles: [] }
    /** Keys whose content the app should take from the server's version. */
    const serverHeld = new Set<string>()
    /** The local object each decision was based on (null when there was none). */
    const examined = new Map<string, LocalDoc | null>()
    let offline = false
    let anyConfirmed = false
    let problem = false

    for (const kind of KINDS) {
      const remoteById = new Map(remote[kind].map((doc) => [doc.id, doc]))
      const localIds = new Set(local[kind].map((doc) => doc.id))
      const pending = state.pending[kind]
      const names = new Set([...local[kind], ...remote[kind]].map((doc) => doc.name))
      const result: LocalDoc[] = []
      const toPush: LocalDoc[] = []
      const isPlaceholder = options.isPlaceholder ?? (() => false)
      // A library that holds nothing but placeholders gives way to the server's records.
      const giveWay =
        remote[kind].length > 0 &&
        local[kind].length > 0 &&
        local[kind].every((doc) => isPlaceholder(kind, doc))

      for (const doc of local[kind]) {
        const onServer = remoteById.get(doc.id)
        const unsynced =
          pending.upsert.includes(doc.id) ||
          !onServer ||
          before.get(kind)!.get(doc.id) !== serialise(doc)
        examined.set(key(kind, doc.id), doc)
        if (giveWay) {
          // Dropped below unless it was edited while this sync was running.
          continue
        }
        if (!unsynced) {
          result.push(onServer!)
          confirm(kind, onServer!)
          serverHeld.add(key(kind, doc.id))
        } else if (onServer && sameDocument(doc, onServer)) {
          // Marked unsynced, yet the server holds exactly this: a push whose
          // reply was lost. Nothing to send.
          result.push(doc)
          confirm(kind, onServer)
          serverHeld.add(key(kind, doc.id))
        } else {
          queueUpsert(kind, doc.id)
          toPush.push(doc)
        }
      }

      // Records the server holds that this browser does not: keep them, unless
      // this browser deleted them, offline or while this sync was running. A
      // placeholder that gave way is dropped, not deleted.
      for (const record of remote[kind]) {
        if (localIds.has(record.id) && !giveWay) continue
        const deletedHere =
          pending.delete.includes(record.id) ||
          (!giveWay && before.get(kind)!.has(record.id))
        if (!deletedHere) {
          result.push(record)
          confirm(kind, record)
          serverHeld.add(key(kind, record.id))
          examined.set(key(kind, record.id), null)
        } else if (!offline) {
          queueDelete(kind, record.id)
          try {
            await removeDoc(kind, record.id)
            anyConfirmed = true
          } catch (error) {
            offline = true
            problem = true
            fail(remoteError(error))
          }
        }
      }

      for (const doc of toPush) {
        if (offline) {
          result.push(doc)
          continue
        }
        try {
          const outcome = await pushDoc(kind, doc, names)
          if (outcome.kind === 'conflict') {
            result.push(outcome.server, outcome.recovery)
            serverHeld.add(key(kind, outcome.server.id))
            serverHeld.add(key(kind, outcome.recovery.id))
            examined.set(key(kind, outcome.recovery.id), null)
          } else {
            // The server stored exactly this object, so the app keeps it.
            result.push(doc)
            serverHeld.add(key(kind, doc.id))
          }
          anyConfirmed = true
        } catch (error) {
          if (remoteError(error).transient) offline = true
          problem = true
          fail(remoteError(error), kind, doc)
          result.push(doc)
        }
      }

      merged[kind] = result
    }

    const latest = options.getLocal()
    const confirmed = new Set<string>()
    const final: Docs = { projects: [], timberProfiles: [] }
    for (const kind of KINDS) {
      const latestById = new Map(latest[kind].map((doc) => [doc.id, doc]))
      const mergedIds = new Set(merged[kind].map((doc) => doc.id))
      for (const record of merged[kind]) {
        const id = key(kind, record.id)
        const current = latestById.get(record.id)
        const base = examined.get(id)
        const wasLocal = base !== null && base !== undefined
        const held = serverHeld.has(id)
        if (held && current && current !== base) {
          // Edited here while the sync was running: keep the edit and push it next.
          queueUpsert(kind, record.id)
          final[kind].push(current)
        } else if (!current && (held ? wasLocal : true)) {
          // Deleted here while the sync was running.
          if (held) queueDelete(kind, record.id)
          else clearPending(kind, record.id)
        } else if (current && !held) {
          // Its push failed; the app keeps its own copy and the record stays queued.
          final[kind].push(current)
        } else {
          final[kind].push(record)
          if (held) confirmed.add(id)
        }
      }
      // Records created here while the sync was running, plus any placeholder
      // the user started editing meanwhile (then it is real work after all).
      for (const doc of latest[kind]) {
        if (mergedIds.has(doc.id)) continue
        if (doc === examined.get(key(kind, doc.id))) continue
        queueUpsert(kind, doc.id)
        final[kind].push(doc)
      }
    }

    persist()
    const snapshot = options.normalise({
      projects: sortByCreatedAt(final.projects) as Project[],
      timberProfiles: sortByCreatedAt(final.timberProfiles) as TimberProfile[],
    })
    for (const kind of KINDS) rememberNormalised(kind, snapshot[kind], confirmed)
    options.onReconciled(snapshot)
    emit({
      pending: countPending(),
      syncedAt: anyConfirmed ? Date.now() : status.syncedAt,
      warning: problem ? status.warning : null,
    })
  }

  /** Pushes everything pending. Only a conflict changes what the app holds. */
  async function pushPending(): Promise<void> {
    let offline = false
    let anyConfirmed = false
    let problem = false
    const adopted: Docs = { projects: [], timberProfiles: [] }

    for (const kind of KINDS) {
      if (offline) break
      const docs = options.getLocal()[kind]
      const names = new Set([...docs, ...adopted[kind]].map((doc) => doc.name))

      for (const id of [...state.pending[kind].upsert]) {
        const doc = docs.find((candidate) => candidate.id === id)
        if (!doc) {
          clearPending(kind, id)
          continue
        }
        try {
          const outcome = await pushDoc(kind, doc, names)
          if (outcome.kind === 'conflict') {
            names.add(outcome.recovery.name)
            adopted[kind].push(outcome.server, outcome.recovery)
          }
          anyConfirmed = true
        } catch (error) {
          const failure = remoteError(error)
          problem = true
          fail(failure, kind, doc)
          if (failure.transient) {
            offline = true
            break
          }
        }
      }

      for (const id of [...state.pending[kind].delete]) {
        try {
          await removeDoc(kind, id)
          anyConfirmed = true
        } catch (error) {
          problem = true
          fail(remoteError(error))
          offline = true
          break
        }
      }
    }

    persist()
    emit({
      pending: countPending(),
      syncedAt: anyConfirmed ? Date.now() : status.syncedAt,
      warning: problem ? status.warning : null,
    })
    if (!KINDS.some((kind) => adopted[kind].length > 0)) return

    const now = options.getLocal()
    const confirmed = new Set<string>()
    const merged: Docs = { projects: [], timberProfiles: [] }
    for (const kind of KINDS) {
      const replacements = new Map(adopted[kind].map((doc) => [doc.id, doc]))
      for (const id of replacements.keys()) confirmed.add(key(kind, id))
      const existing = new Set(now[kind].map((doc) => doc.id))
      merged[kind] = sortByCreatedAt([
        ...now[kind].map((doc) => replacements.get(doc.id) ?? doc),
        ...adopted[kind].filter((doc) => !existing.has(doc.id)),
      ])
    }
    const snapshot = options.normalise({
      projects: merged.projects as Project[],
      timberProfiles: merged.timberProfiles as TimberProfile[],
    })
    for (const kind of KINDS) rememberNormalised(kind, snapshot[kind], confirmed)
    options.onReconciled(snapshot)
  }

  async function startOnce(): Promise<void> {
    cancelRetry()
    try {
      let available = false
      try {
        available = (await options.api.health()).available
      } catch {
        available = false
      }
      if (!available) {
        emit({ mode: 'local' })
        scheduleRetry()
        return
      }
      retryAttempt = 0
      emit({ mode: 'server', warning: null })
      await reconcile()
    } finally {
      started = true
    }
  }

  function run(): Promise<void> {
    if (inflight) return inflight
    // The deferred is assigned before the loop starts, so a pass that finishes
    // without awaiting anything cannot leave a stale promise behind.
    let resolve!: () => void
    let reject!: (reason?: unknown) => void
    inflight = new Promise<void>((res, rej) => {
      resolve = res
      reject = rej
    })
    ;(async () => {
      // Only report "busy" when something is actually sent, so an autosave with
      // nothing to push does not flash a syncing state.
      let busy = false
      const begin = () => {
        if (busy) return
        busy = true
        emit({ busy: true })
      }
      try {
        do {
          if (startQueued) {
            startQueued = false
            begin()
            await startOnce()
          }
          if (flushQueued) {
            flushQueued = false
            if (status.mode === 'server' && countPending() > 0) {
              begin()
              await pushPending()
            } else {
              scheduleRetry()
            }
          }
        } while (startQueued || flushQueued)
      } finally {
        if (busy) emit({ busy: false })
        inflight = null
      }
    })().then(resolve, reject)
    return inflight
  }

  function start(): Promise<void> {
    startQueued = true
    return run()
  }

  function flush(): Promise<void> {
    flushQueued = true
    return run()
  }

  function localChanged(): void {
    if (!started) return
    const local = options.getLocal()
    let changed = false
    for (const kind of KINDS) {
      const docs = local[kind]
      const ids = new Set(docs.map((doc) => doc.id))
      const known = pushed.get(kind)!
      for (const doc of docs) {
        if (known.get(doc.id) !== serialise(doc) && queueUpsert(kind, doc.id)) changed = true
      }
      // Records the server holds that are gone here were deleted while offline.
      for (const id of Object.keys(state.revisions[kind])) {
        if (!ids.has(id) && queueDelete(kind, id)) changed = true
      }
      const remaining = state.pending[kind].upsert.filter((id) => ids.has(id))
      if (remaining.length !== state.pending[kind].upsert.length) {
        state.pending[kind].upsert = remaining
        changed = true
      }
    }
    if (changed) {
      persist()
      emit({ pending: countPending() })
    }
    scheduleFlush()
  }

  return {
    start,
    flush,
    localChanged,
    dispose() {
      cancelRetry()
      if (flushTimer) clearTimeout(flushTimer)
      flushTimer = null
    },
  }
}
