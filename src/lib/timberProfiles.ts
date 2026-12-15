import { formatNumber, normaliseStocks, uid, type StockRow } from './job'
import type { ProjectLibrary, SaveStatus } from './projects'

/**
 * A timber size and the stock it can be bought in: the cross-section, the
 * species, and the lengths with their prices and quantities. A job refers to
 * one by id (see `JobTab.profileId`) and is cut from its stock, so editing a
 * profile changes every job that uses it.
 */
export interface TimberProfile {
  id: string
  name: string
  /** mm; 0 = not set */
  thickness: number
  /** mm; 0 = not set */
  width: number
  /** Species and grade, e.g. "Pine MGP10"; empty when not specified. */
  species: string
  /** The lengths this size can be bought in. Blank quantity means unlimited. */
  stocks: StockRow[]
  createdAt: number
  updatedAt: number
}

/** The fields of a profile a user edits. */
export interface TimberProfileFields {
  name: string
  thickness: number
  width: number
  species: string
  stocks: StockRow[]
}

/** A profile as the lists and pickers show it, with the jobs that select it. */
export interface TimberProfileSummary extends TimberProfile {
  /** Jobs, across every project, that select this profile. */
  jobCount: number
}

export const TIMBER_PROFILES_KEY = 'cutlist.timberProfiles.v1'
/** Where profiles were kept while they were still stock profiles. */
export const LEGACY_STOCK_PROFILES_KEY = 'cutlist.stockProfiles.v1'
export const MAX_PROFILE_NAME = 80
export const MAX_PROFILE_SPECIES = 40
const MAX_PROFILES = 100

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function size(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * Trims and bounds what was typed, filling in whatever is missing. A stock row
 * needs a length to be kept: the blank ones are only there to type into.
 * Accepts untrusted input.
 */
export function cleanTimberProfileFields(input: unknown): TimberProfileFields {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  return {
    name: text(raw.name, MAX_PROFILE_NAME),
    thickness: size(raw.thickness),
    width: size(raw.width),
    species: text(raw.species, MAX_PROFILE_SPECIES),
    stocks: normaliseStocks(raw.stocks).filter((stock) => stock.length > 0),
  }
}

/** The cleaned fields, under a name that is never blank. */
function namedFields(input: unknown): TimberProfileFields {
  const fields = cleanTimberProfileFields(input)
  return fields.name ? fields : { ...fields, name: 'Timber profile' }
}

export function createTimberProfile(input: unknown): TimberProfile {
  const now = Date.now()
  return { id: uid('profile'), ...namedFields(input), createdAt: now, updatedAt: now }
}

function mm(value: number): string {
  return value > 0 ? formatNumber(value, 1) : '—'
}

/** "90 × 45 mm"; a missing side shows as "—", and "Size not set" when both are. */
export function profileDimension(profile: Pick<TimberProfile, 'thickness' | 'width'>): string {
  if (profile.thickness <= 0 && profile.width <= 0) return 'Size not set'
  return `${mm(profile.thickness)} × ${mm(profile.width)} mm`
}

/**
 * The name a new profile starts with, such as "90 × 45 Pine MGP10", until the
 * user types a name of their own. Empty when there is nothing to name it by.
 */
export function suggestTimberProfileName(
  profile: Pick<TimberProfile, 'thickness' | 'width' | 'species'>,
): string {
  const { thickness, width } = profile
  const sizeText =
    thickness > 0 && width > 0
      ? `${formatNumber(thickness, 1)} × ${formatNumber(width, 1)}`
      : thickness > 0
        ? `${formatNumber(thickness, 1)} mm`
        : width > 0
          ? `${formatNumber(width, 1)} mm`
          : ''
  const species = text(profile.species, MAX_PROFILE_SPECIES)
  return [sizeText, species].filter(Boolean).join(' ').slice(0, MAX_PROFILE_NAME)
}

/**
 * Accepts either the saved payload (`{ version, profiles }`) or a bare array,
 * as the sync engine passes. Returns null when the input is not a profile
 * collection at all.
 */
export function normaliseTimberProfiles(input: unknown): TimberProfile[] | null {
  let list: unknown[]
  if (Array.isArray(input)) {
    list = input
  } else if (input && typeof input === 'object' && Array.isArray((input as { profiles?: unknown }).profiles)) {
    list = (input as { profiles: unknown[] }).profiles
  } else {
    return null
  }

  const profiles: TimberProfile[] = []
  const ids = new Set<string>()
  for (const item of list) {
    if (profiles.length >= MAX_PROFILES) break
    if (!item || typeof item !== 'object') continue
    const candidate = item as Partial<TimberProfile>
    const { name, thickness, width, species, stocks } = namedFields(candidate)

    let id = typeof candidate.id === 'string' && candidate.id ? candidate.id : uid('profile')
    if (ids.has(id)) id = uid('profile')
    ids.add(id)

    const createdAt =
      typeof candidate.createdAt === 'number' && Number.isFinite(candidate.createdAt)
        ? candidate.createdAt
        : Date.now()
    const updatedAt =
      typeof candidate.updatedAt === 'number' && Number.isFinite(candidate.updatedAt)
        ? candidate.updatedAt
        : createdAt

    profiles.push({ id, name, thickness, width, species, stocks, createdAt, updatedAt })
  }
  return profiles
}

export function loadTimberProfiles(): TimberProfile[] {
  if (typeof localStorage === 'undefined') return []
  try {
    // An app that predates timber profiles left them under the stock-profile key.
    const raw =
      localStorage.getItem(TIMBER_PROFILES_KEY) ?? localStorage.getItem(LEGACY_STOCK_PROFILES_KEY)
    if (!raw) return []
    return normaliseTimberProfiles(JSON.parse(raw)) ?? []
  } catch {
    // Corrupt or unavailable storage: start with no profiles.
    return []
  }
}

export function saveTimberProfiles(profiles: TimberProfile[]): SaveStatus {
  if (typeof localStorage === 'undefined') return 'failed'
  try {
    localStorage.setItem(TIMBER_PROFILES_KEY, JSON.stringify({ version: 1, profiles }))
    return 'full'
  } catch {
    return 'failed'
  }
}

/** How many jobs, across every project, select each profile. */
export function profileJobCounts(library: ProjectLibrary): Map<string, number> {
  const counts = new Map<string, number>()
  for (const project of library.projects) {
    for (const tab of project.workspace.tabs) {
      if (!tab.profileId) continue
      counts.set(tab.profileId, (counts.get(tab.profileId) ?? 0) + 1)
    }
  }
  return counts
}

export function timberProfileSummaries(
  profiles: TimberProfile[],
  library: ProjectLibrary,
): TimberProfileSummary[] {
  const counts = profileJobCounts(library)
  return profiles.map((profile) => ({ ...profile, jobCount: counts.get(profile.id) ?? 0 }))
}

export function uniqueTimberProfileName(
  profiles: TimberProfile[],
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
