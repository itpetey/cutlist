import type { Objective, SolverInput } from './solverTypes'

export interface PartRow {
  id: string
  label: string
  /** mm */
  length: number
  qty: number
}

export interface StockRow {
  id: string
  name: string
  /** mm */
  length: number
  /** AUD per piece */
  price: number
  /** null = unlimited */
  qty: number | null
}

export interface JobSettings {
  /** mm */
  kerf: number
  /** mm */
  leftTrim: number
  /** mm */
  rightTrim: number
  /** mm */
  minRemnant: number
  /** ms, 0 = unlimited */
  timeLimitMs: number
}

export interface Job {
  parts: PartRow[]
  stocks: StockRow[]
  settings: JobSettings
}

export const TIME_LIMITS = [
  { value: 2_000, label: 'Fast · 2 s' },
  { value: 10_000, label: 'Balanced · 10 s' },
  { value: 30_000, label: 'Thorough · 30 s' },
  { value: 60_000, label: 'Maximum · 60 s' },
]

export function uid(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 10)
      : Math.random().toString(36).slice(2, 12)
  return `${prefix}_${rand}`
}

export function newPart(overrides: Partial<PartRow> = {}): PartRow {
  return { id: uid('part'), label: '', length: 0, qty: 1, ...overrides }
}

export function newStock(overrides: Partial<StockRow> = {}): StockRow {
  return { id: uid('stock'), name: '', length: 0, price: 0, qty: null, ...overrides }
}

const DEFAULT_SETTINGS: JobSettings = {
  kerf: 3,
  leftTrim: 0,
  rightTrim: 0,
  minRemnant: 300,
  timeLimitMs: 10_000,
}

export function defaultSettings(): JobSettings {
  return { ...DEFAULT_SETTINGS }
}

/**
 * Fills in the defaults for anything missing from a cutting setup. Returns
 * null when there is none at all, so a caller can tell "not saved" apart from
 * "saved in part".
 */
export function normaliseSettings(input: unknown): JobSettings | null {
  if (!input || typeof input !== 'object') return null
  const raw = input as Partial<JobSettings>
  const fallback = DEFAULT_SETTINGS
  return {
    kerf: isFiniteNumber(raw.kerf) ? raw.kerf : fallback.kerf,
    leftTrim: isFiniteNumber(raw.leftTrim) ? raw.leftTrim : fallback.leftTrim,
    rightTrim: isFiniteNumber(raw.rightTrim) ? raw.rightTrim : fallback.rightTrim,
    minRemnant: isFiniteNumber(raw.minRemnant) ? raw.minRemnant : fallback.minRemnant,
    timeLimitMs: isFiniteNumber(raw.timeLimitMs) ? raw.timeLimitMs : fallback.timeLimitMs,
  }
}

/**
 * A new job: one empty part row to type into, and the default cutting setup,
 * which a project's jobs share (see `Workspace.settings`). It has no stock of
 * its own; that comes from the timber profile it selects.
 */
export function blankJob(): Job {
  return {
    settings: defaultSettings(),
    stocks: [],
    parts: [newPart()],
  }
}

export const LEGACY_JOB_KEY = 'cutlist.job.v1'

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Fills in defaults and drops anything that is not an object. Shared by the
 * stock of timber profiles and by the job snapshots that solved plans keep.
 */
export function normaliseStocks(input: unknown): StockRow[] {
  if (!Array.isArray(input)) return []
  return input
    .filter((s): s is StockRow => !!s && typeof s === 'object')
    .map((s) => ({
      id: typeof s.id === 'string' ? s.id : uid('stock'),
      name: typeof s.name === 'string' ? s.name : '',
      length: isFiniteNumber(s.length) ? s.length : 0,
      price: isFiniteNumber(s.price) ? s.price : 0,
      qty: s.qty === null || !isFiniteNumber(s.qty) ? null : s.qty,
    }))
}

export function normaliseJob(input: unknown): Job | null {
  if (!input || typeof input !== 'object') return null
  const raw = input as Partial<Job>
  const settings = normaliseSettings(raw.settings)
  if (!Array.isArray(raw.parts) || !Array.isArray(raw.stocks) || !settings) return null

  const parts: PartRow[] = raw.parts
    .filter((p): p is PartRow => !!p && typeof p === 'object')
    .map((p) => ({
      id: typeof p.id === 'string' ? p.id : uid('part'),
      label: typeof p.label === 'string' ? p.label : '',
      length: isFiniteNumber(p.length) ? p.length : 0,
      qty: isFiniteNumber(p.qty) ? p.qty : 0,
    }))

  return { parts, stocks: normaliseStocks(raw.stocks), settings }
}

export function loadJob(): Job {
  if (typeof localStorage === 'undefined') return blankJob()
  try {
    const raw = localStorage.getItem(LEGACY_JOB_KEY)
    if (!raw) return blankJob()
    const parsed = normaliseJob(JSON.parse(raw))
    if (!parsed) return blankJob()
    if (parsed.parts.length === 0 && parsed.stocks.length === 0) return blankJob()
    return parsed
  } catch {
    return blankJob()
  }
}

export function jobKey(job: Job): string {
  // Canonical, order-independent key. Property order must not matter: jobs are
  // normalised on load, which can reorder object keys.
  return JSON.stringify([
    job.parts.map((p) => [p.id, p.label, p.length, p.qty]),
    job.stocks.map((s) => [s.id, s.name, s.length, s.price, s.qty]),
    [
      job.settings.kerf,
      job.settings.leftTrim,
      job.settings.rightTrim,
      job.settings.minRemnant,
      job.settings.timeLimitMs,
    ],
  ])
}

const MM_TO_UM = 1000

export function buildSolverInput(job: Job, mode: Objective): SolverInput {
  const parts = job.parts
    .filter((p) => p.qty > 0)
    .map((p) => ({
      id: p.id,
      lengthUm: Math.round(p.length * MM_TO_UM),
      qty: Math.max(1, Math.round(p.qty)),
    }))

  const stocks = job.stocks
    .filter((s) => s.length > 0 && s.price >= 0 && (s.qty === null || s.qty > 0))
    .map((s) => ({
      id: s.id,
      lengthUm: Math.round(s.length * MM_TO_UM),
      priceCents: Math.round(s.price * 100),
      qty: s.qty === null ? null : Math.max(1, Math.round(s.qty)),
    }))

  return {
    parts,
    stocks,
    options: {
      mode,
      kerfUm: Math.round(Math.max(0, job.settings.kerf) * MM_TO_UM),
      leftTrimUm: Math.round(Math.max(0, job.settings.leftTrim) * MM_TO_UM),
      rightTrimUm: Math.round(Math.max(0, job.settings.rightTrim) * MM_TO_UM),
      minRemnantUm: Math.round(Math.max(0, job.settings.minRemnant) * MM_TO_UM),
      timeLimitMs: job.settings.timeLimitMs,
    },
  }
}

export function stockLabel(stock: StockRow | undefined, fallbackLengthUm: number): string {
  if (stock?.name?.trim()) return stock.name.trim()
  const mm = fallbackLengthUm / MM_TO_UM
  return `${formatNumber(mm, 0)} mm stock`
}

export function formatNumber(value: number, maxDigits = 1): string {
  return new Intl.NumberFormat('en-AU', { maximumFractionDigits: maxDigits }).format(value)
}
