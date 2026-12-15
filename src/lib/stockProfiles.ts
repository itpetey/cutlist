import { normaliseStocks, uid, type Job, type StockRow } from './job'
import type { SaveStatus } from './projects'

/**
 * A named, reusable stock list. Profiles are independent of jobs: applying one
 * copies its rows into the job with fresh ids, so editing the job never edits
 * the profile and vice versa.
 */
export interface StockProfile {
  id: string
  name: string
  stocks: StockRow[]
  createdAt: number
  updatedAt: number
}

export interface StockProfileSummary {
  id: string
  name: string
  stockCount: number
  updatedAt: number
}

export const STOCK_PROFILES_KEY = 'cutlist.stockProfiles.v1'
const MAX_PROFILES = 100
const MAX_NAME = 80

export function createStockProfile(name: string, stocks: StockRow[]): StockProfile {
  const now = Date.now()
  return {
    id: uid('list'),
    name,
    stocks: stocks.map((stock) => ({ ...stock })),
    createdAt: now,
    updatedAt: now,
  }
}

/** The rows of a job worth keeping: blank rows (no length) are left out. */
export function stocksFromJob(job: Job): StockRow[] {
  return job.stocks.filter((stock) => stock.length > 0).map((stock) => ({ ...stock }))
}

/** Replaces the job's stock table with copies of the profile's rows. */
export function applyStockProfile(job: Job, profile: StockProfile): Job {
  return {
    ...job,
    stocks: profile.stocks.map((stock) => ({ ...stock, id: uid('stock') })),
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Accepts either the saved payload (`{ version, profiles }`) or a bare array,
 * as the sync engine passes. Returns null when the input is not a profile
 * collection at all.
 */
export function normaliseStockProfiles(input: unknown): StockProfile[] | null {
  let list: unknown[]
  if (Array.isArray(input)) {
    list = input
  } else if (input && typeof input === 'object' && Array.isArray((input as { profiles?: unknown }).profiles)) {
    list = (input as { profiles: unknown[] }).profiles
  } else {
    return null
  }

  const profiles: StockProfile[] = []
  const ids = new Set<string>()
  for (const item of list) {
    if (profiles.length >= MAX_PROFILES) break
    if (!item || typeof item !== 'object') continue
    const candidate = item as Partial<StockProfile>
    if (!Array.isArray(candidate.stocks)) continue

    let id = typeof candidate.id === 'string' && candidate.id ? candidate.id : uid('list')
    if (ids.has(id)) id = uid('list')
    ids.add(id)

    const name =
      typeof candidate.name === 'string' && candidate.name.trim()
        ? candidate.name.trim().slice(0, MAX_NAME)
        : 'Stock list'
    const createdAt = isFiniteNumber(candidate.createdAt) ? candidate.createdAt : Date.now()
    const updatedAt = isFiniteNumber(candidate.updatedAt) ? candidate.updatedAt : createdAt

    profiles.push({ id, name, stocks: normaliseStocks(candidate.stocks), createdAt, updatedAt })
  }
  return profiles
}

export function loadStockProfiles(): StockProfile[] {
  if (typeof localStorage === 'undefined') return []
  try {
    const raw = localStorage.getItem(STOCK_PROFILES_KEY)
    if (!raw) return []
    return normaliseStockProfiles(JSON.parse(raw)) ?? []
  } catch {
    // Corrupt or unavailable storage: start with no profiles.
    return []
  }
}

export function saveStockProfiles(profiles: StockProfile[]): SaveStatus {
  if (typeof localStorage === 'undefined') return 'failed'
  try {
    localStorage.setItem(STOCK_PROFILES_KEY, JSON.stringify({ version: 1, profiles }))
    return 'full'
  } catch {
    return 'failed'
  }
}

export function stockProfileSummaries(profiles: StockProfile[]): StockProfileSummary[] {
  return profiles.map((profile) => ({
    id: profile.id,
    name: profile.name,
    stockCount: profile.stocks.length,
    updatedAt: profile.updatedAt,
  }))
}

export function nextStockProfileName(profiles: Array<{ name: string }>): string {
  const names = new Set(profiles.map((profile) => profile.name))
  let n = 1
  while (names.has(`Stock list ${n}`)) n++
  return `Stock list ${n}`
}

export function uniqueStockProfileName(
  profiles: StockProfile[],
  base: string,
  excludeId?: string,
): string {
  const names = new Set(
    profiles.filter((profile) => profile.id !== excludeId).map((profile) => profile.name),
  )
  if (!names.has(base)) return base
  let n = 2
  while (names.has(`${base} ${n}`)) n++
  return `${base} ${n}`
}
