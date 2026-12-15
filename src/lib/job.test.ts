import { describe, expect, it } from 'vitest'
import { blankJob, jobKey, newPart, newStock, normaliseJob, type Job } from './job'

const DEFAULTS = { kerf: 3, leftTrim: 0, rightTrim: 0, minRemnant: 300, timeLimitMs: 10_000 }

/** A filled-in job, so the key has names, labels and quantities to cover. */
function filledJob(): Job {
  return {
    settings: { ...DEFAULTS },
    stocks: [
      newStock({ name: 'Offcut', length: 1200, price: 1.5, qty: 4 }),
      newStock({ name: 'Pine', length: 2400, price: 9.9 }),
    ],
    parts: [newPart({ label: 'Shelf', length: 900, qty: 6 }), newPart({ length: 450, qty: 8 })],
  }
}

describe('jobKey', () => {
  it('is stable across save, reload and normalisation', () => {
    const job = filledJob()
    const roundTripped = normaliseJob(JSON.parse(JSON.stringify(job)))
    expect(roundTripped).not.toBeNull()
    // normaliseJob builds the object in a different property order; the key
    // must still match so saved results are not discarded on reload.
    expect(jobKey(roundTripped as Job)).toBe(jobKey(job))
  })

  it('changes when an input changes', () => {
    const job = filledJob()
    const changed: Job = { ...job, settings: { ...job.settings, kerf: 4 } }
    expect(jobKey(changed)).not.toBe(jobKey(job))
  })
})

describe('blankJob', () => {
  it('starts with the default settings and one empty part row to type into', () => {
    const job = blankJob()

    expect(job.settings).toEqual(DEFAULTS)
    // A job has no stock of its own: it cuts from its timber profile’s.
    expect(job.stocks).toEqual([])
    expect(job.parts.map((part) => [part.label, part.length, part.qty])).toEqual([['', 0, 1]])
  })

  it('gives every job its own copy of the settings and rows', () => {
    const job = blankJob()
    job.settings.kerf = 4
    job.parts[0].qty = 5

    const fresh = blankJob()
    expect(fresh.settings.kerf).toBe(3)
    expect(fresh.parts[0].qty).toBe(1)
  })
})

describe('normaliseJob', () => {
  it('fills missing settings with the defaults', () => {
    const job = normaliseJob({ parts: [], stocks: [], settings: { kerf: 4 } })

    expect(job?.settings).toEqual({ ...DEFAULTS, kerf: 4 })
  })
})
