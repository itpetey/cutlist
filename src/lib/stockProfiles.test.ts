import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { blankJob, newStock, sampleJob, type StockRow } from './job'
import {
  applyStockProfile,
  createStockProfile,
  loadStockProfiles,
  nextStockProfileName,
  normaliseStockProfiles,
  saveStockProfiles,
  STOCK_PROFILES_KEY,
  stockProfileSummaries,
  stocksFromJob,
  uniqueStockProfileName,
} from './stockProfiles'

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

const rows = (): StockRow[] => [
  { id: 'stock_a', name: '2.4 m pine', length: 2400, price: 9.9, qty: null },
  { id: 'stock_b', name: '1.2 m offcut', length: 1200, price: 1.5, qty: 4 },
]

describe('stock profiles', () => {
  it('creates a profile with its own copy of the rows', () => {
    const source = rows()
    const profile = createStockProfile('Pine', source)

    expect(profile.id).toMatch(/^list_/)
    expect(profile.name).toBe('Pine')
    expect(profile.createdAt).toBe(profile.updatedAt)
    expect(profile.stocks).toEqual(source)
    expect(profile.stocks[0]).not.toBe(source[0])
  })

  it('collects the rows of a job, leaving out blank ones', () => {
    const job = sampleJob()
    job.stocks.push(newStock({ name: '', length: 0, price: 0 }))

    const stocks = stocksFromJob(job)

    expect(stocks).toHaveLength(job.stocks.length - 1)
    expect(stocks.some((stock) => stock.length === 0)).toBe(false)
    // Editing the job afterwards does not touch the profile's rows.
    job.stocks[0].price = 99
    expect(stocks[0].price).toBe(1.5)
  })

  it('applies a profile with fresh row ids and leaves the rest of the job alone', () => {
    const job = blankJob()
    job.parts[0].label = 'Shelf'
    job.settings.kerf = 4
    const profile = createStockProfile('Pine', rows())

    const applied = applyStockProfile(job, profile)

    expect(applied.stocks.map((stock) => [stock.name, stock.length, stock.price, stock.qty])).toEqual(
      profile.stocks.map((stock) => [stock.name, stock.length, stock.price, stock.qty]),
    )
    expect(applied.stocks.map((stock) => stock.id)).not.toEqual(profile.stocks.map((stock) => stock.id))
    expect(applied.stocks[0].id).not.toBe(applied.stocks[1].id)
    expect(applied.parts).toEqual(job.parts)
    expect(applied.settings).toEqual(job.settings)
    // Changing the job's copy leaves the profile as it was.
    applied.stocks[0].price = 100
    expect(profile.stocks[0].price).toBe(9.9)
  })

  it('saves and restores profiles', () => {
    const profile = createStockProfile('Pine', rows())
    expect(saveStockProfiles([profile])).toBe('full')
    expect(JSON.parse(store.get(STOCK_PROFILES_KEY)!)).toEqual({ version: 1, profiles: [profile] })

    const loaded = loadStockProfiles()
    expect(loaded).toEqual([profile])
  })

  it('starts with no profiles when nothing usable is stored', () => {
    expect(loadStockProfiles()).toEqual([])
    store.set(STOCK_PROFILES_KEY, '{not json')
    expect(loadStockProfiles()).toEqual([])
    store.set(STOCK_PROFILES_KEY, JSON.stringify({ version: 1, profiles: 'nope' }))
    expect(loadStockProfiles()).toEqual([])
  })

  it('normalises profiles from any source', () => {
    const normalised = normaliseStockProfiles({
      version: 1,
      profiles: [
        { id: 'list_a', name: '  Pine  ', stocks: rows(), createdAt: 10, updatedAt: 20 },
        { id: 'list_a', name: '', stocks: [{ name: 'No id', length: 'x', price: 3 }, 'junk'] },
        { name: 'No stocks at all' },
        null,
      ],
    })

    expect(normalised).toHaveLength(2)
    expect(normalised![0]).toMatchObject({ id: 'list_a', name: 'Pine', createdAt: 10, updatedAt: 20 })
    // Duplicate ids get a new one; names are trimmed and defaulted.
    expect(normalised![1].id).not.toBe('list_a')
    expect(normalised![1].name).toBe('Stock list')
    expect(normalised![1].stocks).toEqual([{ id: expect.stringMatching(/^stock_/), name: 'No id', length: 0, price: 3, qty: null }])
    expect(normalised![1].createdAt).toBe(normalised![1].updatedAt)

    // A bare array is accepted too, as the sync engine passes one.
    expect(normaliseStockProfiles([createStockProfile('Bare', rows())])).toHaveLength(1)
    expect(normaliseStockProfiles({ something: 'else' })).toBeNull()
    expect(normaliseStockProfiles(undefined)).toBeNull()
  })

  it('keeps at most 100 profiles', () => {
    const many = Array.from({ length: 120 }, (_, index) => ({ name: `List ${index}`, stocks: [] }))
    expect(normaliseStockProfiles(many)).toHaveLength(100)
  })

  it('summarises profiles and generates unique names', () => {
    const first = createStockProfile('Stock list 1', rows())
    const second = createStockProfile('Pine', [rows()[0]])

    expect(stockProfileSummaries([first, second])).toEqual([
      { id: first.id, name: 'Stock list 1', stockCount: 2, updatedAt: first.updatedAt },
      { id: second.id, name: 'Pine', stockCount: 1, updatedAt: second.updatedAt },
    ])
    expect(nextStockProfileName([first])).toBe('Stock list 2')
    expect(uniqueStockProfileName([first, second], 'Pine')).toBe('Pine 2')
    expect(uniqueStockProfileName([first, second], 'Pine', second.id)).toBe('Pine')
    expect(uniqueStockProfileName([first, second], 'New')).toBe('New')
  })

  it('reports a failed save', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
    } as unknown as Storage)
    expect(saveStockProfiles([createStockProfile('Pine', rows())])).toBe('failed')
  })
})
