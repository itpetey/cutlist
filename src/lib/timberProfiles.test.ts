import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createProject } from './projects'
import { blankJob, defaultSettings, newStock, type StockRow } from './job'
import {
  LEGACY_STOCK_PROFILES_KEY,
  MAX_PROFILE_NAME,
  MAX_PROFILE_SPECIES,
  TIMBER_PROFILES_KEY,
  cleanTimberProfileFields,
  createTimberProfile,
  loadTimberProfiles,
  normaliseTimberProfiles,
  profileDimension,
  profileJobCounts,
  saveTimberProfiles,
  suggestTimberProfileName,
  timberProfileSummaries,
  uniqueTimberProfileName,
} from './timberProfiles'
import { createTab } from './workspace'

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
  newStock({ name: '1.2 m offcut', length: 1200, price: 1.5, qty: 4 }),
  newStock({ name: '2.4 m pine', length: 2400, price: 9.9, qty: null }),
]
const fields = { name: '90 × 45 Pine', thickness: 90, width: 45, species: 'Pine MGP10', stocks: rows() }

describe('timber profiles', () => {
  it('creates a profile from the typed fields, with an id and timestamps', () => {
    const profile = createTimberProfile(fields)

    expect(profile).toEqual({ ...fields, id: expect.stringMatching(/^profile_/), createdAt: expect.any(Number), updatedAt: expect.any(Number) })
    expect(profile.updatedAt).toBe(profile.createdAt)
  })

  it('cleans up what was typed and fills in whatever is missing', () => {
    expect(
      cleanTimberProfileFields({ name: '  Pine  ', thickness: 90, width: 'wide', species: ' MGP10 ' }),
    ).toEqual({ name: 'Pine', thickness: 90, width: 0, species: 'MGP10', stocks: [] })
    expect(cleanTimberProfileFields(undefined)).toEqual({ name: '', thickness: 0, width: 0, species: '', stocks: [] })
    expect(cleanTimberProfileFields('junk')).toEqual({ name: '', thickness: 0, width: 0, species: '', stocks: [] })
    expect(cleanTimberProfileFields({ thickness: -5, width: Number.NaN })).toMatchObject({ thickness: 0, width: 0 })
  })

  it('keeps names and species within their limits', () => {
    const cleaned = cleanTimberProfileFields({
      name: 'n'.repeat(100),
      species: 's'.repeat(60),
    })

    expect(cleaned.name).toHaveLength(MAX_PROFILE_NAME)
    expect(cleaned.species).toHaveLength(MAX_PROFILE_SPECIES)
  })

  it('gives a profile with no name something to be called', () => {
    expect(createTimberProfile({ thickness: 90, width: 45 }).name).toBe('Timber profile')
  })

  it('keeps its stock rows as they are, ids included, and completes a row with only some fields', () => {
    const good = rows()
    const partial = { id: 'stock_x', name: 'Offcut', length: 900 }

    const { stocks } = cleanTimberProfileFields({ name: 'Pine', stocks: [...good, partial, 'junk', null] })

    // The ids survive: a job's solved plan refers to them.
    expect(stocks.map((stock) => stock.id)).toEqual([good[0].id, good[1].id, 'stock_x'])
    expect(stocks[2]).toEqual({ id: 'stock_x', name: 'Offcut', length: 900, price: 0, qty: null })
  })

  it('leaves out stock rows with nothing typed into them', () => {
    const { stocks } = cleanTimberProfileFields({
      name: 'Pine',
      stocks: [...rows(), newStock(), newStock({ name: 'Blank length' })],
    })

    expect(stocks.map((stock) => stock.name)).toEqual(['1.2 m offcut', '2.4 m pine'])
  })

  it('saves and restores profiles, stock included', () => {
    const profile = createTimberProfile(fields)

    expect(saveTimberProfiles([profile])).toBe('full')
    expect(JSON.parse(store.get(TIMBER_PROFILES_KEY)!)).toEqual({ version: 1, profiles: [profile] })
    expect(loadTimberProfiles()).toEqual([profile])
  })

  it('starts with no profiles when nothing usable is saved', () => {
    expect(loadTimberProfiles()).toEqual([])
    store.set(TIMBER_PROFILES_KEY, '{not json')
    expect(loadTimberProfiles()).toEqual([])
    store.set(TIMBER_PROFILES_KEY, JSON.stringify({ version: 1, profiles: 'nope' }))
    expect(loadTimberProfiles()).toEqual([])
  })

  it('reports a save that failed', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
    } as unknown as Storage)

    expect(saveTimberProfiles([createTimberProfile(fields)])).toBe('failed')
  })
})

describe('profiles saved as stock profiles', () => {
  const legacySave = {
    version: 1,
    profiles: [
      {
        id: 'list_a',
        name: 'Pine list',
        stocks: [
          { id: 'stock_1', name: '2.4 m pine', length: 2400, price: 9.9, qty: null },
          { id: 'stock_2', name: '', length: 0, price: 0, qty: null },
        ],
        createdAt: 10,
        updatedAt: 20,
      },
    ],
  }

  it('keep their stock rows and name, until the size is filled in', () => {
    store.set(LEGACY_STOCK_PROFILES_KEY, JSON.stringify(legacySave))

    expect(loadTimberProfiles()).toEqual([
      {
        id: 'list_a',
        name: 'Pine list',
        thickness: 0,
        width: 0,
        species: '',
        stocks: [{ id: 'stock_1', name: '2.4 m pine', length: 2400, price: 9.9, qty: null }],
        createdAt: 10,
        updatedAt: 20,
      },
    ])
  })

  it('are saved again under the current key, never the old one', () => {
    store.set(LEGACY_STOCK_PROFILES_KEY, JSON.stringify(legacySave))
    const loaded = loadTimberProfiles()

    saveTimberProfiles(loaded)

    expect(JSON.parse(store.get(TIMBER_PROFILES_KEY)!)).toEqual({ version: 1, profiles: loaded })
    // The old save is left as it was, for an older app that might still read it.
    expect(store.get(LEGACY_STOCK_PROFILES_KEY)).toBe(JSON.stringify(legacySave))
  })

  it('give way once a current save exists', () => {
    store.set(LEGACY_STOCK_PROFILES_KEY, JSON.stringify(legacySave))
    const current = createTimberProfile(fields)
    store.set(TIMBER_PROFILES_KEY, JSON.stringify({ version: 1, profiles: [current] }))

    expect(loadTimberProfiles()).toEqual([current])
  })
})

describe('normaliseTimberProfiles', () => {
  it('accepts a bare array, as the sync engine passes, as well as a save payload', () => {
    const profile = createTimberProfile(fields)

    expect(normaliseTimberProfiles([profile])).toEqual([profile])
    expect(normaliseTimberProfiles({ version: 1, profiles: [profile] })).toEqual([profile])
  })

  it('returns null for anything that is not a profile collection', () => {
    expect(normaliseTimberProfiles({ something: 'else' })).toBeNull()
    expect(normaliseTimberProfiles(undefined)).toBeNull()
    expect(normaliseTimberProfiles('profiles')).toBeNull()
  })

  it('fills in defaults, repairs duplicates and drops what is not an object', () => {
    const normalised = normaliseTimberProfiles([
      { id: 'profile_a', ...fields, createdAt: 10, updatedAt: 20 },
      { id: 'profile_a', name: '', thickness: 'x', stocks: 'not a list', createdAt: 'soon' },
      null,
      'junk',
      42,
    ])

    expect(normalised).toHaveLength(2)
    expect(normalised![0]).toEqual({ id: 'profile_a', ...fields, createdAt: 10, updatedAt: 20 })
    // The second keeps a name and gets its own id; its timestamps fall back to now.
    expect(normalised![1].id).not.toBe('profile_a')
    expect(normalised![1]).toMatchObject({ name: 'Timber profile', thickness: 0, width: 0, stocks: [] })
    expect(normalised![1].updatedAt).toBe(normalised![1].createdAt)
  })

  it('keeps at most 100 profiles', () => {
    const many = Array.from({ length: 120 }, (_, index) => ({ id: `profile_${index}`, name: `Profile ${index}` }))

    expect(normaliseTimberProfiles(many)).toHaveLength(100)
  })
})

describe('profile names and sizes', () => {
  it('describes the size, marking a missing side', () => {
    expect(profileDimension({ thickness: 90, width: 45 })).toBe('90 × 45 mm')
    expect(profileDimension({ thickness: 19, width: 0 })).toBe('19 × — mm')
    expect(profileDimension({ thickness: 0, width: 0 })).toBe('Size not set')
    expect(profileDimension({ thickness: 12.5, width: 90 })).toBe('12.5 × 90 mm')
  })

  it('suggests a name from the size and species', () => {
    expect(suggestTimberProfileName({ thickness: 90, width: 45, species: 'Pine MGP10' })).toBe('90 × 45 Pine MGP10')
    expect(suggestTimberProfileName({ thickness: 90, width: 0, species: '' })).toBe('90 mm')
    expect(suggestTimberProfileName({ thickness: 0, width: 0, species: 'Hardwood' })).toBe('Hardwood')
    expect(suggestTimberProfileName({ thickness: 0, width: 0, species: '' })).toBe('')
  })

  it('keeps names apart', () => {
    const first = createTimberProfile(fields)
    const second = createTimberProfile({ ...fields, name: 'Decking' })

    // A new profile, or a rename, that takes a name already in use gets the next free number.
    expect(uniqueTimberProfileName([first, second], fields.name)).toBe(`${fields.name} 2`)
    expect(uniqueTimberProfileName([first, second], fields.name, second.id)).toBe(`${fields.name} 2`)
    // A profile keeps its own name when it is saved again unchanged.
    expect(uniqueTimberProfileName([first, second], 'Decking', second.id)).toBe('Decking')
    expect(uniqueTimberProfileName([first], 'New')).toBe('New')
  })
})

describe('jobs using each profile', () => {
  it('counts the jobs that select a profile, across every project', () => {
    const joists = createTab(blankJob(), 'Joists', 'profile_a')
    const beams = createTab(blankJob(), 'Beams', 'profile_a')
    const unlabelled = createTab(blankJob(), 'Job 3')
    const deck = createTab(blankJob(), 'Deck', 'profile_b')
    const here = createProject('House', {
      tabs: [joists, beams, unlabelled],
      activeTabId: joists.id,
      settings: defaultSettings(),
    })
    const there = createProject('Shed', { tabs: [deck], activeTabId: deck.id, settings: defaultSettings() })
    const library = { activeProjectId: here.id, projects: [here, there] }

    expect([...profileJobCounts(library)]).toEqual([
      ['profile_a', 2],
      ['profile_b', 1],
    ])
  })

  it('summarise each profile with its job count', () => {
    const used = createTimberProfile(fields)
    const unused = createTimberProfile({ ...fields, name: 'Decking' })
    const tab = createTab(blankJob(), 'Joists', used.id)
    const project = createProject('House', { tabs: [tab], activeTabId: tab.id, settings: defaultSettings() })
    const library = { activeProjectId: project.id, projects: [project] }

    const summaries = timberProfileSummaries([used, unused], library)

    expect(summaries.map((profile) => [profile.id, profile.jobCount])).toEqual([
      [used.id, 1],
      [unused.id, 0],
    ])
    expect(summaries[0]).toEqual({ ...used, jobCount: 1 })
  })
})
