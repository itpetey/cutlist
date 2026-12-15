import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request, type IncomingHttpHeaders } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp, type App } from './index.mjs'

/** A minimal but valid project document, as the browser would send it. */
function project(id: string, name = id, extra: Record<string, unknown> = {}): Record<string, any> {
  return {
    id,
    name,
    workspace: {
      activeTabId: `tab_${id}`,
      tabs: [
        {
          id: `tab_${id}`,
          name: 'Job 1',
          job: { parts: [], stocks: [], settings: { kerf: 3 } },
          view: 'price',
          price: null,
          waste: null,
          solvedJob: null,
          solvedKey: null,
        },
      ],
    },
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  }
}

function profile(id: string, name = id, extra: Record<string, unknown> = {}) {
  return {
    id,
    name,
    thickness: 90,
    width: 45,
    species: 'Pine MGP10',
    stocks: [{ id: `stock_${id}`, name: '2.4 m pine', length: 2400, price: 9.9, qty: null }],
    createdAt: 1,
    updatedAt: 2,
    ...extra,
  }
}

let root: string
let app: App
let base: string
let port: number

const json = (response: Response) => response.json() as Promise<Record<string, any>>
const put = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
const raw = (path: string, headers: Record<string, string>, method = 'GET') =>
  rawRequest(port, path, headers, method)

/** Node's fetch will not send a chosen Host header, so this goes one level down. */
function rawRequest(
  port: number,
  path: string,
  headers: Record<string, string>,
  method = 'GET',
): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path, method, headers },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        )
      },
    )
    req.on('error', reject)
    req.end()
  })
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'cutlist-server-'))
  app = createApp({ dataDir: join(root, 'data'), distDir: join(root, 'dist'), maxProjects: 3 })
  const { port: listening } = await app.listen(0, '127.0.0.1')
  port = listening
  base = `http://127.0.0.1:${port}`
})

afterAll(async () => {
  await app.close()
  rmSync(root, { recursive: true, force: true })
})

describe('health', () => {
  it('reports availability and counts', async () => {
    const response = await fetch(`${base}/api/health`)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await json(response)).toEqual({ available: true, projects: 0, timberProfiles: 0 })
  })
})

describe('projects and timber profiles', () => {
  it('creates with If-None-Match and refuses to create twice', async () => {
    const created = await put('/api/projects/p1', project('p1', 'Site A'), { 'If-None-Match': '*' })
    expect(created.status).toBe(201)
    expect(created.headers.get('etag')).toBe('"1"')
    expect(await json(created)).toMatchObject({ id: 'p1', name: 'Site A', revision: 1, createdAt: 1 })

    const again = await put('/api/projects/p1', project('p1', 'Site A'), { 'If-None-Match': '*' })
    expect(again.status).toBe(412)
    expect(await json(again)).toMatchObject({
      error: 'precondition-failed',
      current: { id: 'p1', revision: 1 },
    })
  })

  it('updates only the revision the client has seen', async () => {
    const stale = await put('/api/projects/p1', project('p1', 'Site A, edited'), { 'If-Match': '"7"' })
    expect(stale.status).toBe(412)
    expect((await json(stale)).current.revision).toBe(1)

    const ok = await put('/api/projects/p1', project('p1', 'Site A, edited', { updatedAt: 5 }), {
      'If-Match': '"1"',
    })
    expect(ok.status).toBe(200)
    expect(ok.headers.get('etag')).toBe('"2"')
    expect(await json(ok)).toMatchObject({ name: 'Site A, edited', revision: 2, updatedAt: 5 })

    const fresh = await fetch(`${base}/api/projects/p1`)
    expect(fresh.headers.get('etag')).toBe('"2"')
    expect((await json(fresh)).workspace.tabs[0].name).toBe('Job 1')
  })

  it('lists records, singly and together', async () => {
    await put('/api/projects/p2', project('p2', 'Site B', { createdAt: 0 }))
    await put('/api/timber-profiles/l1', profile('l1', 'Pine'), { 'If-None-Match': '*' })

    const projects = await json(await fetch(`${base}/api/projects`))
    // Ordered by creation, so the oldest comes first.
    expect(projects.projects.map((p: { id: string }) => p.id)).toEqual(['p2', 'p1'])

    const state = await json(await fetch(`${base}/api/state`))
    expect(state.projects).toHaveLength(2)
    expect(state.timberProfiles).toMatchObject([{ id: 'l1', name: 'Pine', revision: 1 }])
    expect(await json(await fetch(`${base}/api/timber-profiles/l1`))).toMatchObject({ id: 'l1', revision: 1 })
  })

  it('keeps a project’s shared cutting setup, and takes a project saved without one', async () => {
    // The setup every job in a project cuts with lives on its workspace, beside the tabs.
    const setup = { kerf: 4, leftTrim: 0, rightTrim: 10, minRemnant: 300, timeLimitMs: 30_000 }
    const shared = project('shared', 'Site C')
    shared.workspace = { ...shared.workspace, settings: setup }
    expect((await put('/api/projects/shared', shared, { 'If-None-Match': '*' })).status).toBe(201)
    expect((await json(await fetch(`${base}/api/projects/shared`))).workspace.settings).toEqual(setup)
    await fetch(`${base}/api/projects/shared`, { method: 'DELETE' })

    // A project saved before the setup was shared has none on its workspace.
    const old = project('legacy', 'Old')
    expect((await put('/api/projects/legacy', old, { 'If-None-Match': '*' })).status).toBe(201)
    expect((await json(await fetch(`${base}/api/projects/legacy`))).workspace).not.toHaveProperty('settings')
    await fetch(`${base}/api/projects/legacy`, { method: 'DELETE' })
  })

  it('keeps a profile’s size, species and stock rows, and defaults a missing size', async () => {
    const sized = await put('/api/timber-profiles/size1', profile('size1', 'Joists'), {
      'If-None-Match': '*',
    })
    expect(await json(sized)).toEqual({
      ...profile('size1', 'Joists'),
      revision: 1,
    })

    // A record from before profiles had a size is accepted with no size. It
    // is a stock list, so its rows are kept.
    const unsized = await put(
      '/api/timber-profiles/old1',
      { id: 'old1', name: 'Old list', stocks: profile('old1').stocks },
      { 'If-None-Match': '*' },
    )
    expect(unsized.status).toBe(201)
    expect(await json(unsized)).toEqual({
      id: 'old1',
      name: 'Old list',
      thickness: 0,
      width: 0,
      species: '',
      stocks: profile('old1').stocks,
      createdAt: expect.any(Number),
      updatedAt: expect.any(Number),
      revision: 1,
    })
  })

  it('is idempotent on delete', async () => {
    expect((await fetch(`${base}/api/projects/p2`, { method: 'DELETE' })).status).toBe(204)
    expect((await fetch(`${base}/api/projects/p2`, { method: 'DELETE' })).status).toBe(204)
    expect((await fetch(`${base}/api/projects/p2`)).status).toBe(404)
    expect((await json(await fetch(`${base}/api/projects/p2`))).error).toBe('not-found')
  })

  it('puts unconditionally when no precondition is sent', async () => {
    const response = await put('/api/projects/p1', project('p1', 'Imported'))
    expect(response.status).toBe(200)
    expect(await json(response)).toMatchObject({ name: 'Imported', revision: 3 })
  })

  it('enforces the record limit per kind', async () => {
    for (const id of ['p3', 'p4']) {
      expect((await put(`/api/projects/${id}`, project(id))).status).toBe(201)
    }
    const over = await put('/api/projects/p5', project('p5'))
    expect(over.status).toBe(409)
    expect((await json(over)).error).toBe('limit-reached')
    // Other kinds are counted separately.
    expect((await put('/api/timber-profiles/l2', profile('l2'))).status).toBe(201)
  })
})

describe('validation', () => {
  it('rejects malformed requests with a reason', async () => {
    const cases: Array<[string, unknown, Record<string, string>, string]> = [
      ['/api/projects/bad%20id', project('bad id'), {}, 'Invalid id.'],
      ['/api/projects/x', 'not json', {}, 'not valid JSON'],
      ['/api/projects/x', { name: 'x' }, {}, 'at least one job tab'],
      ['/api/projects/x', { ...project('x'), workspace: { tabs: [{ id: 't', job: { parts: [] } }], activeTabId: 't' } }, {}, 'parts, stocks and settings'],
      ['/api/projects/x', { ...project('other'), name: 'x' }, {}, 'does not match the URL'],
      ['/api/projects/x', { ...project('x'), name: '   ' }, {}, 'A name of'],
      ['/api/projects/x', { ...project('x'), name: 'n'.repeat(81) }, {}, 'A name of'],
      ['/api/timber-profiles/x', { name: 'x', thickness: 'wide' }, {}, 'thickness must be a size'],
      ['/api/timber-profiles/x', { name: 'x', width: -45 }, {}, 'width must be a size'],
      ['/api/timber-profiles/x', { name: 'x', species: 10 }, {}, 'species must be text'],
      ['/api/timber-profiles/x', { name: 'x', stocks: 'nope' }, {}, 'stocks array'],
      [
        '/api/timber-profiles/x',
        { name: 'x', stocks: [{ id: 's', name: '', length: 2400, price: 'free', qty: null }] },
        {},
        'Every stock row',
      ],
    ]
    for (const [path, body, headers, message] of cases) {
      const response = await put(path, body, headers)
      const payload = await json(response)
      expect(response.status, `${path}: ${JSON.stringify(body)}`).toBe(400)
      expect(payload.error, path).toBe('bad-request')
      expect(payload.message, path).toContain(message)
    }
  })

  it('rejects preconditions it cannot evaluate', async () => {
    const weird = await put('/api/projects/p1', project('p1'), { 'If-Match': 'abc' })
    expect(weird.status).toBe(400)
    const none = await put('/api/projects/p1', project('p1'), { 'If-None-Match': '"1"' })
    expect(none.status).toBe(400)
  })

  it('answers 404 outside the API and 405 with the allowed methods', async () => {
    expect((await json(await fetch(`${base}/api/nope`))).error).toBe('not-found')
    const post = await fetch(`${base}/api/projects/p1`, { method: 'POST' })
    expect(post.status).toBe(405)
    expect(post.headers.get('allow')).toBe('GET, PUT, DELETE')
  })

  it('does not create the record when the body is invalid', async () => {
    expect((await fetch(`${base}/api/projects/x`)).status).toBe(404)
  })
})

describe('access rules', () => {
  it('refuses API calls made through an unlisted hostname', async () => {
    const rebinding = await raw('/api/health', { Host: 'evil.example' })
    expect(rebinding.status).toBe(403)
    expect(JSON.parse(rebinding.body).error).toBe('forbidden')
  })

  it('accepts localhost and IP literals', async () => {
    expect((await raw('/api/health', { Host: 'localhost:8787' })).status).toBe(200)
    expect((await raw('/api/health', { Host: '192.168.1.10:8787' })).status).toBe(200)
    expect((await raw('/api/health', { Host: '[::1]:8787' })).status).toBe(200)
  })

  it('does not allow other origins unless configured', async () => {
    const preflight = await raw(
      '/api/projects/p1',
      { Host: '127.0.0.1', Origin: 'http://evil.example', 'Access-Control-Request-Method': 'PUT' },
      'OPTIONS',
    )
    expect(preflight.status).toBe(405)
    expect(preflight.headers['access-control-allow-origin']).toBeUndefined()
  })
})

describe('allowed hosts and origins', () => {
  let restricted: App
  let restrictedPort: number

  beforeAll(async () => {
    restricted = createApp({
      dataDir: join(root, 'data-restricted'),
      distDir: join(root, 'dist'),
      allowedHosts: ['Cutlist.Local'],
      allowedOrigins: ['http://localhost:5173'],
    })
    restrictedPort = (await restricted.listen(0, '127.0.0.1')).port
  })

  afterAll(async () => {
    await restricted.close()
  })

  it('lets configured hostnames and origins through', async () => {
    const byName = await rawRequest(restrictedPort, '/api/health', { Host: 'cutlist.local' })
    expect(byName.status).toBe(200)

    const preflight = await rawRequest(
      restrictedPort,
      '/api/projects/x',
      { Host: '127.0.0.1', Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'PUT' },
      'OPTIONS',
    )
    expect(preflight.status).toBe(204)
    expect(preflight.headers['access-control-allow-origin']).toBe('http://localhost:5173')

    const other = await rawRequest(
      restrictedPort,
      '/api/projects/x',
      { Host: '127.0.0.1', Origin: 'http://other.example', 'Access-Control-Request-Method': 'PUT' },
      'OPTIONS',
    )
    expect(other.status).toBe(405)
    expect(other.headers['access-control-allow-origin']).toBeUndefined()
  })
})

describe('static app', () => {
  const dist = () => join(root, 'dist')

  afterEach(() => {
    rmSync(dist(), { recursive: true, force: true })
  })

  it('explains how to build when dist/ is missing', async () => {
    const response = await fetch(base + '/')
    expect(response.status).toBe(404)
    expect(await response.text()).toContain('npm run build')
  })

  it('serves the app with a single-page fallback and caching rules', async () => {
    mkdirSync(join(dist(), 'assets'), { recursive: true })
    writeFileSync(join(dist(), 'index.html'), '<!doctype html><title>Cutlist</title>')
    writeFileSync(join(dist(), 'assets', 'app-abc123.js'), 'console.log("app")')
    writeFileSync(join(dist(), 'favicon.svg'), '<svg />')

    const page = await fetch(base + '/')
    expect(page.status).toBe(200)
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(page.headers.get('cache-control')).toBe('no-cache')
    expect(page.headers.get('content-security-policy')).toContain("default-src 'self'")
    expect(page.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await page.text()).toContain('<title>Cutlist</title>')

    const asset = await fetch(base + '/assets/app-abc123.js')
    expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(asset.headers.get('content-type')).toBe('text/javascript; charset=utf-8')

    // Deep links fall back to the app; a missing asset must not.
    expect(await (await fetch(base + '/some/deep/link')).text()).toContain('<title>Cutlist</title>')
    expect((await fetch(base + '/assets/missing.js')).status).toBe(404)

    const head = await fetch(base + '/', { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.headers.get('content-length')).toBe(String('<!doctype html><title>Cutlist</title>'.length))
    expect(await head.text()).toBe('')

    expect((await fetch(base + '/favicon.svg')).headers.get('content-type')).toBe('image/svg+xml')
  })

  it('never serves files from outside dist/', async () => {
    mkdirSync(dist(), { recursive: true })
    writeFileSync(join(dist(), 'index.html'), '<!doctype html><title>Cutlist</title>')
    const secret = join(root, 'secret.txt')
    writeFileSync(secret, 'top secret')

    for (const path of ['/%2e%2e/secret.txt', '/..%2Fsecret.txt', '/assets/..%2F..%2Fsecret.txt', '/%00']) {
      const response = await fetch(base + path)
      const text = await response.text()
      expect(text, path).not.toContain('top secret')
      expect([200, 404], path).toContain(response.status)
    }
    // The URL parser folds "/api/.." into a static path, which stays inside dist/.
    const folded = await fetch(base + '/api/../secret.txt')
    expect(folded.status).toBe(404)
    expect(await folded.text()).not.toContain('top secret')
    expect((await fetch(base + '/', { method: 'POST' })).status).toBe(405)
  })
})

describe('persistence', () => {
  it('keeps records across a restart', async () => {
    const dataDir = join(root, 'data-restart')
    const distDir = join(root, 'dist')
    const first = createApp({ dataDir, distDir })
    const { port } = await first.listen(0, '127.0.0.1')
    await fetch(`http://127.0.0.1:${port}/api/projects/keep`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(project('keep', 'Kept')),
    })
    await first.close()

    const second = createApp({ dataDir, distDir })
    const again = await second.listen(0, '127.0.0.1')
    try {
      const state = await json(await fetch(`http://127.0.0.1:${again.port}/api/state`))
      expect(state.projects).toMatchObject([{ id: 'keep', name: 'Kept', revision: 1 }])
      expect(state.timberProfiles).toEqual([])
    } finally {
      await second.close()
    }
  })
})

describe('profiles saved as stock profiles', () => {
  it('are carried over with their revisions, so later edits continue from them', async () => {
    const dataDir = join(root, 'data-legacy')
    const distDir = join(root, 'dist')
    mkdirSync(dataDir, { recursive: true })
    // The table an earlier server made, holding one stock profile at revision 3.
    const old = new DatabaseSync(join(dataDir, 'cutlist.sqlite'))
    old.exec(`CREATE TABLE stock_profiles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      revision INTEGER NOT NULL,
      data TEXT NOT NULL
    )`)
    old
      .prepare('INSERT INTO stock_profiles VALUES (?, ?, ?, ?, ?, ?)')
      .run('list_a', 'Pine list', 1, 2, 3, JSON.stringify({ id: 'list_a', name: 'Pine list', stocks: [] }))
    old.close()

    const upgraded = createApp({ dataDir, distDir })
    const { port } = await upgraded.listen(0, '127.0.0.1')
    const origin = `http://127.0.0.1:${port}`
    try {
      // The document is kept as it was found; the browser drops the old stock rows.
      expect(await json(await fetch(`${origin}/api/timber-profiles/list_a`))).toMatchObject({
        id: 'list_a',
        name: 'Pine list',
        stocks: [],
        revision: 3,
      })
      expect((await json(await fetch(`${origin}/api/health`))).timberProfiles).toBe(1)
      // The old route is gone, so nothing is half-kept under it.
      expect((await fetch(`${origin}/api/stock-profiles`)).status).toBe(404)

      // An edit guarded by the carried revision builds on it.
      const edited = await fetch(`${origin}/api/timber-profiles/list_a`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'If-Match': '"3"' },
        body: JSON.stringify(profile('list_a', 'Pine list')),
      })
      expect(edited.status).toBe(200)
      expect(await json(edited)).toMatchObject({ name: 'Pine list', thickness: 90, revision: 4 })
    } finally {
      await upgraded.close()
    }
  })

  it('are not looked for once the new table exists', async () => {
    const dataDir = join(root, 'data-current')
    const distDir = join(root, 'dist')
    mkdirSync(dataDir, { recursive: true })
    // A current database first, so the next start must not touch any old table.
    const first = createApp({ dataDir, distDir })
    await first.listen(0, '127.0.0.1')
    await first.close()

    const stray = new DatabaseSync(join(dataDir, 'cutlist.sqlite'))
    stray.exec('CREATE TABLE stock_profiles (id TEXT PRIMARY KEY)')
    stray.prepare('INSERT INTO stock_profiles VALUES (?)').run('stray')
    stray.close()

    const second = createApp({ dataDir, distDir })
    const { port } = await second.listen(0, '127.0.0.1')
    try {
      const state = await json(await fetch(`http://127.0.0.1:${port}/api/state`))
      expect(state.timberProfiles).toEqual([])
    } finally {
      await second.close()
    }
  })
})
