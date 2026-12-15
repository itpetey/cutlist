// @ts-check
/**
 * Cutlist persistence server.
 *
 * Serves the built app from dist/ and a small JSON API that keeps projects and
 * timber profiles in a SQLite file. The browser owns the document schema (it
 * normalises everything it loads); the server only checks the shape it needs
 * in order to store, list and version records.
 *
 *   npm start                                   # http://127.0.0.1:8787
 *   HOST=0.0.0.0 DATA_DIR=/data node server/index.mjs
 *
 * API (JSON unless noted):
 *   GET    /api/health
 *   GET    /api/state                              { projects, timberProfiles }
 *   GET    /api/projects | /api/timber-profiles    { projects | timberProfiles }
 *   PUT    /api/projects/:id | /api/timber-profiles/:id
 *          If-None-Match: * creates only when absent; If-Match: "<rev>" updates
 *          only that revision (412 otherwise, with the current record in the
 *          body). Without either header the put is unconditional.
 *   DELETE /api/projects/:id | /api/timber-profiles/:id   204, idempotent
 *
 * There is no authentication: the API is meant for a trusted network. Put it
 * behind a reverse proxy that adds login before exposing it more widely.
 */
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { isIP } from 'node:net'
import { dirname, extname, join, posix, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
const MAX_NAME_LENGTH = 80
const MAX_BODY_BYTES = 16 * 1024 * 1024

/**
 * @typedef {'projects' | 'timberProfiles'} Kind
 */

/**
 * @typedef {object} Precondition
 * @property {number | undefined} [ifMatch]      revision the current record must have
 * @property {boolean} [ifNoneMatch]             the record must not exist yet
 */

/**
 * A record as stored: the browser's document plus the server's bookkeeping.
 * @typedef {Record<string, unknown> & { id: string, revision: number, name: string, createdAt: number, updatedAt: number }} StoredRecord
 */

/** @typedef {import('node:http').IncomingMessage} Request */
/** @typedef {import('node:http').ServerResponse} Response */

class ApiError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   * @param {Record<string, unknown>} [extra]
   */
  constructor(status, code, message, extra) {
    super(message)
    this.status = status
    this.code = code
    this.extra = extra
  }
}

/**
 * @param {number} status
 * @param {string} message
 * @param {string} allow
 */
function methodNotAllowed(status, message, allow) {
  return new ApiError(status, 'method-not-allowed', message, { allow })
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * @param {unknown} value
 * @returns {value is number}
 */
function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Checks the fields every record shares. Anything optional gets a default.
 * @param {unknown} body
 * @param {string} id
 * @returns {{ name: string, createdAt: number, updatedAt: number }}
 */
function validateCommon(body, id) {
  if (!isObject(body)) throw new ApiError(400, 'bad-request', 'The request body must be a JSON object.')
  if (body.id !== undefined && body.id !== id) {
    throw new ApiError(400, 'bad-request', 'The id in the body does not match the URL.')
  }
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (!name || name.length > MAX_NAME_LENGTH) {
    throw new ApiError(400, 'bad-request', `A name of 1 to ${MAX_NAME_LENGTH} characters is required.`)
  }
  const createdAt = isFiniteNumber(body.createdAt) ? body.createdAt : Date.now()
  const updatedAt = isFiniteNumber(body.updatedAt) ? body.updatedAt : createdAt
  return { name, createdAt, updatedAt }
}

/**
 * @param {Record<string, unknown>} body
 * @returns {Record<string, unknown>} the document part of the record
 */
function validateProject(body) {
  const workspace = body.workspace
  if (
    !isObject(workspace) ||
    !Array.isArray(workspace.tabs) ||
    workspace.tabs.length === 0 ||
    typeof workspace.activeTabId !== 'string'
  ) {
    throw new ApiError(400, 'bad-request', 'A project needs a workspace with at least one job tab.')
  }
  for (const tab of workspace.tabs) {
    if (!isObject(tab) || typeof tab.id !== 'string' || !isObject(tab.job)) {
      throw new ApiError(400, 'bad-request', 'Every job tab needs an id and a job.')
    }
    const job = tab.job
    if (!Array.isArray(job.parts) || !Array.isArray(job.stocks) || !isObject(job.settings)) {
      throw new ApiError(400, 'bad-request', 'Every job needs parts, stocks and settings.')
    }
  }
  return { workspace }
}

/**
 * A profile's size is optional (an older record has none) but, when given, it
 * must be a number of millimetres. Its stock rows are checked like a job's.
 * @param {Record<string, unknown>} body
 * @returns {Record<string, unknown>} the document part of the record
 */
function validateTimberProfile(body) {
  const dimension = (/** @type {unknown} */ value, /** @type {string} */ side) => {
    if (value === undefined) return 0
    if (!isFiniteNumber(value) || value < 0) {
      throw new ApiError(400, 'bad-request', `A timber profile’s ${side} must be a size in millimetres.`)
    }
    return value
  }
  if (body.species !== undefined && typeof body.species !== 'string') {
    throw new ApiError(400, 'bad-request', 'A timber profile’s species must be text.')
  }
  const stocks = body.stocks ?? []
  if (!Array.isArray(stocks)) {
    throw new ApiError(400, 'bad-request', 'A timber profile needs a stocks array.')
  }
  for (const stock of stocks) {
    if (
      !isObject(stock) ||
      typeof stock.id !== 'string' ||
      typeof stock.name !== 'string' ||
      !isFiniteNumber(stock.length) ||
      !isFiniteNumber(stock.price) ||
      !(stock.qty === null || isFiniteNumber(stock.qty))
    ) {
      throw new ApiError(
        400,
        'bad-request',
        'Every stock row needs an id, name, length, price and qty (null for unlimited).',
      )
    }
  }
  return {
    thickness: dimension(body.thickness, 'thickness'),
    width: dimension(body.width, 'width'),
    species: body.species ?? '',
    stocks,
  }
}

const TABLES = { projects: 'projects', timberProfiles: 'timber_profiles' }
const LABELS = { projects: 'projects', timberProfiles: 'timber profiles' }
const VALIDATORS = { projects: validateProject, timberProfiles: validateTimberProfile }

/**
 * @typedef {object} Store
 * @property {(kind: Kind) => StoredRecord[]} list
 * @property {(kind: Kind, id: string) => StoredRecord | undefined} get
 * @property {(kind: Kind) => number} count
 * @property {(kind: Kind, record: NewRecord, precondition: Precondition) => { record: StoredRecord, created: boolean }} put
 * @property {(kind: Kind, id: string) => boolean} remove
 * @property {() => void} close
 */

/** @typedef {Record<string, import('node:sqlite').SQLOutputValue>} Row */

/** A record on its way into the store, before it has a revision. */
/** @typedef {{ id: string, name: string, createdAt: number, updatedAt: number } & Record<string, unknown>} NewRecord */

/**
 * @param {string} file
 * @param {Record<Kind, number>} limits
 * @returns {Store}
 */
export function createStore(file, limits) {
  mkdirSync(dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL')
  // Profiles were stock profiles before they took on a timber size. Renaming
  // the table keeps every record, its stock rows and its revision; the
  // browser gives each record its size fields when it next loads them.
  const hasTable = (/** @type {string} */ name) =>
    !!db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)
  if (hasTable('stock_profiles') && !hasTable('timber_profiles')) {
    db.exec('ALTER TABLE stock_profiles RENAME TO timber_profiles')
  }
  for (const table of Object.values(TABLES)) {
    db.exec(`CREATE TABLE IF NOT EXISTS ${table} (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      revision INTEGER NOT NULL,
      data TEXT NOT NULL
    )`)
  }

  /**
   * @param {Row} row
   * @returns {StoredRecord}
   */
  const toRecord = (row) => ({ ...JSON.parse(String(row.data)), revision: Number(row.revision) })

  return {
    list(kind) {
      const rows = db
        .prepare(`SELECT data, revision FROM ${TABLES[kind]} ORDER BY created_at ASC, id ASC`)
        .all()
      return rows.map(toRecord)
    },
    get(kind, id) {
      const row = db.prepare(`SELECT data, revision FROM ${TABLES[kind]} WHERE id = ?`).get(id)
      return row ? toRecord(row) : undefined
    },
    count(kind) {
      const row = db.prepare(`SELECT COUNT(*) AS total FROM ${TABLES[kind]}`).get()
      return Number(row?.total ?? 0)
    },
    put(kind, record, precondition) {
      const table = TABLES[kind]
      // One transaction, so the check and the write cannot interleave.
      db.exec('BEGIN IMMEDIATE')
      try {
        const row = db.prepare(`SELECT data, revision FROM ${table} WHERE id = ?`).get(record.id)
        if (precondition.ifNoneMatch && row) {
          throw new ApiError(412, 'precondition-failed', 'The record already exists.', {
            current: toRecord(row),
          })
        }
        if (
          precondition.ifMatch !== undefined &&
          (!row || Number(row.revision) !== precondition.ifMatch)
        ) {
          throw new ApiError(
            412,
            'precondition-failed',
            'The record changed on the server since it was last loaded here.',
            { current: row ? toRecord(row) : null },
          )
        }

        let revision
        let created = false
        if (row) {
          db.prepare(
            `UPDATE ${table} SET name = ?, updated_at = ?, revision = revision + 1, data = ? WHERE id = ?`,
          ).run(record.name, record.updatedAt, JSON.stringify(record), record.id)
          revision = Number(row.revision) + 1
        } else {
          const total = db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get()
          if (Number(total?.total ?? 0) >= limits[kind]) {
            throw new ApiError(
              409,
              'limit-reached',
              `The server keeps at most ${limits[kind]} ${LABELS[kind]}. Delete one to add another.`,
            )
          }
          db.prepare(
            `INSERT INTO ${table} (id, name, created_at, updated_at, revision, data) VALUES (?, ?, ?, ?, 1, ?)`,
          ).run(record.id, record.name, record.createdAt, record.updatedAt, JSON.stringify(record))
          revision = 1
          created = true
        }
        db.exec('COMMIT')
        return { record: /** @type {StoredRecord} */ ({ ...record, revision }), created }
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
    remove(kind, id) {
      return Number(db.prepare(`DELETE FROM ${TABLES[kind]} WHERE id = ?`).run(id).changes) > 0
    },
    close() {
      db.close()
    },
  }
}

/* -------------------------------------------------------------------- http */

/** @type {Record<string, string>} */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data:; connect-src 'self'; worker-src 'self'; object-src 'none'; " +
    "base-uri 'self'; frame-ancestors 'none'",
}

const ROUTE = /^\/api\/(projects|timber-profiles)(?:\/([^/]+))?\/?$/

/** @type {Record<'projects' | 'timber-profiles', Kind>} */
const KIND_BY_PATH = { projects: 'projects', 'timber-profiles': 'timberProfiles' }

/**
 * @param {Request} req
 * @param {Response} res
 * @param {number} status
 * @param {unknown} body
 */
function sendJson(req, res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  })
  res.end(req.method === 'HEAD' ? undefined : payload)
}

/**
 * @param {Response} res
 * @param {number} status
 * @param {string} message
 */
function sendText(res, status, message) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(message),
    'Cache-Control': 'no-store',
  })
  res.end(message)
}

/** Reads a request body up to the limit. Anything larger is drained and refused with 413. */
function readBody(/** @type {Request} */ req) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = []
    let size = 0
    let tooLarge = false
    req.on('data', (/** @type {Buffer} */ chunk) => {
      if (tooLarge) return
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        tooLarge = true
        chunks.length = 0
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (tooLarge) {
        reject(new ApiError(413, 'too-large', 'The record is too large for the server to store.'))
      } else {
        resolve(Buffer.concat(chunks).toString('utf8'))
      }
    })
    req.on('error', reject)
  })
}

/**
 * @param {import('node:http').IncomingHttpHeaders} headers
 * @returns {Precondition}
 */
function parsePrecondition(headers) {
  /** @type {Precondition} */
  const precondition = { ifMatch: undefined, ifNoneMatch: false }
  const none = headers['if-none-match']
  if (none !== undefined) {
    if (none.trim() !== '*') throw new ApiError(400, 'bad-request', 'If-None-Match only supports "*".')
    precondition.ifNoneMatch = true
  }
  const match = headers['if-match']
  if (match !== undefined) {
    const revision = Number(match.replace(/^"|"$/g, ''))
    if (!Number.isInteger(revision) || revision < 1) {
      throw new ApiError(400, 'bad-request', 'If-Match must be a quoted revision such as "3".')
    }
    precondition.ifMatch = revision
  }
  return precondition
}

/**
 * @param {Request} req
 * @param {Response} res
 * @param {URL} url
 * @param {Store} store
 */
async function handleApi(req, res, url, store) {
  const read = (/** @type {string} */ message) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw methodNotAllowed(405, message, 'GET, HEAD')
  }

  if (url.pathname === '/api/health') {
    read('Use GET.')
    sendJson(req, res, 200, {
      available: true,
      projects: store.count('projects'),
      timberProfiles: store.count('timberProfiles'),
    })
    return
  }
  if (url.pathname === '/api/state') {
    read('Use GET.')
    sendJson(req, res, 200, {
      projects: store.list('projects'),
      timberProfiles: store.list('timberProfiles'),
    })
    return
  }

  const match = ROUTE.exec(url.pathname)
  if (!match) throw new ApiError(404, 'not-found', 'Unknown API route.')
  const kind = KIND_BY_PATH[/** @type {'projects' | 'timber-profiles'} */ (match[1])]
  const id = match[2] === undefined ? undefined : decodeURIComponent(match[2])

  if (id === undefined) {
    read('Use GET.')
    sendJson(req, res, 200, { [kind]: store.list(kind) })
    return
  }
  if (!ID_PATTERN.test(id)) throw new ApiError(400, 'bad-request', 'Invalid id.')

  switch (req.method) {
    case 'GET':
    case 'HEAD': {
      const record = store.get(kind, id)
      if (!record) throw new ApiError(404, 'not-found', 'No such record.')
      res.setHeader('ETag', `"${record.revision}"`)
      sendJson(req, res, 200, record)
      return
    }
    case 'PUT': {
      /** @type {unknown} */
      let body
      try {
        body = JSON.parse(await readBody(req))
      } catch (error) {
        if (error instanceof ApiError) throw error
        throw new ApiError(400, 'bad-request', 'The body is not valid JSON.')
      }
      const common = validateCommon(body, id)
      const document = VALIDATORS[kind](/** @type {Record<string, unknown>} */ (body))
      const { record, created } = store.put(
        kind,
        { id, ...common, ...document },
        parsePrecondition(req.headers),
      )
      res.setHeader('ETag', `"${record.revision}"`)
      sendJson(req, res, created ? 201 : 200, record)
      return
    }
    case 'DELETE': {
      store.remove(kind, id)
      res.writeHead(204)
      res.end()
      return
    }
    default:
      throw methodNotAllowed(405, 'Use GET, PUT or DELETE.', 'GET, PUT, DELETE')
  }
}

/**
 * Serves dist/ with a single-page fallback. Anything under /assets/ is hashed
 * by the build, so it can be cached for good; everything else revalidates.
 * @param {Request} req
 * @param {Response} res
 * @param {string} pathname
 * @param {string} distDir
 */
function serveStatic(req, res, pathname, distDir) {
  const indexPath = join(distDir, 'index.html')
  if (!existsSync(indexPath)) {
    sendText(res, 404, 'dist/ has not been built. Run `npm run build` first, or use `npm run dev`.')
    return
  }

  /** @type {string} */
  let decoded
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    decoded = '\0'
  }
  const root = distDir.endsWith(sep) ? distDir : distDir + sep
  let file = resolve(distDir, '.' + posix.normalize(decoded))
  if (decoded.includes('\0') || (file !== distDir && !file.startsWith(root))) {
    sendText(res, 404, 'Not found.')
    return
  }
  if (!existsSync(file) || !statSync(file).isFile()) {
    if (extname(decoded)) {
      sendText(res, 404, 'Not found.')
      return
    }
    file = indexPath
  }

  const body = readFileSync(file)
  res.writeHead(200, {
    'Content-Type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': decoded.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  })
  res.end(req.method === 'HEAD' ? undefined : body)
}

/**
 * The API has no login, so a page on another origin must not be able to reach
 * it through the user's browser. Requests sent through a hostname are only
 * accepted when listed; IP literals and localhost always are. That keeps
 * `http://192.168.1.10:8787` working while blocking DNS rebinding.
 * @param {string | undefined} hostHeader
 * @param {Set<string>} allowed
 */
function isAllowedHost(hostHeader, allowed) {
  if (!hostHeader) return false
  const value = hostHeader.trim().toLowerCase()
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(value)
  const hostname = bracketed ? bracketed[1] : value.replace(/:\d+$/, '')
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    isIP(hostname) !== 0 ||
    allowed.has(hostname)
  )
}

/**
 * @typedef {object} App
 * @property {import('node:http').Server} server
 * @property {Store} store
 * @property {(port: number, host: string) => Promise<{ port: number, url: string }>} listen
 * @property {() => Promise<void>} close
 */

/**
 * @typedef {object} AppOptions
 * @property {string} dataDir
 * @property {string} distDir
 * @property {number} [maxProjects]
 * @property {number} [maxTimberProfiles]
 * @property {string[]} [allowedHosts]     extra hostnames that may call the API
 * @property {string[]} [allowedOrigins]   origins allowed cross-origin API access ("*" for any)
 */

/**
 * @param {AppOptions} options
 * @returns {App}
 */
export function createApp(options) {
  const store = createStore(join(options.dataDir, 'cutlist.sqlite'), {
    projects: options.maxProjects ?? 100,
    timberProfiles: options.maxTimberProfiles ?? 100,
  })
  const distDir = resolve(options.distDir)
  const allowedHosts = new Set((options.allowedHosts ?? []).map((host) => host.toLowerCase()))
  const allowedOrigins = new Set(options.allowedOrigins ?? [])

  const server = createServer((req, res) => {
    for (const [header, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(header, value)
    const url = new URL(req.url ?? '/', 'http://localhost')
    handle(req, res, url).catch((error) => {
      if (error instanceof ApiError) {
        const { allow, ...extra } = error.extra ?? {}
        if (allow) res.setHeader('Allow', String(allow))
        sendJson(req, res, error.status, { error: error.code, message: error.message, ...extra })
        return
      }
      console.error(error)
      if (res.headersSent) res.destroy()
      else sendJson(req, res, 500, { error: 'internal', message: 'The server hit an unexpected error.' })
    })
  })

  /**
   * @param {Request} req
   * @param {Response} res
   * @param {URL} url
   */
  async function handle(req, res, url) {
    const isApi = url.pathname === '/api' || url.pathname.startsWith('/api/')
    if (isApi) {
      if (!isAllowedHost(req.headers.host, allowedHosts)) {
        throw new ApiError(403, 'forbidden', 'This host is not allowed to use the API. Add it to CUTLIST_ALLOWED_HOSTS.')
      }
      const origin = req.headers.origin
      const allowedOrigin = !!origin && (allowedOrigins.has('*') || allowedOrigins.has(origin))
      if (origin && allowedOrigin) {
        res.setHeader('Access-Control-Allow-Origin', allowedOrigins.has('*') ? '*' : String(origin))
        res.setHeader('Vary', 'Origin')
        res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, DELETE, OPTIONS')
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, If-Match, If-None-Match')
      }
      // A preflight from an origin that is not allowed gets no CORS headers.
      if (req.method === 'OPTIONS') {
        res.writeHead(allowedOrigin ? 204 : 405, { Allow: 'GET, PUT, DELETE' })
        res.end()
        return
      }
      await handleApi(req, res, url, store)
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      throw methodNotAllowed(405, 'The app is served over GET only.', 'GET, HEAD')
    }
    serveStatic(req, res, url.pathname, distDir)
  }

  return {
    server,
    store,
    listen(port, host) {
      return new Promise((resolvePromise, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          server.off('error', reject)
          const address = server.address()
          const actual = typeof address === 'object' && address ? address.port : port
          resolvePromise({ port: actual, url: `http://${host === '0.0.0.0' ? 'localhost' : host}:${actual}` })
        })
      })
    },
    async close() {
      /** @type {Promise<void>} */
      const closed = new Promise((done) => server.close(() => done()))
      await closed
      store.close()
    },
  }
}

const csv = (/** @type {string | undefined} */ value) =>
  (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)

function main() {
  const host = process.env.HOST || '127.0.0.1'
  const port = Number(process.env.PORT) || 8787
  const dataDir = process.env.DATA_DIR || join(import.meta.dirname, '..', '.data')
  const app = createApp({
    dataDir,
    distDir: join(import.meta.dirname, '..', 'dist'),
    allowedHosts: csv(process.env.CUTLIST_ALLOWED_HOSTS),
    allowedOrigins: csv(process.env.CUTLIST_ALLOWED_ORIGINS),
  })

  app
    .listen(port, host)
    .then(({ url }) => {
      console.log(`Cutlist server on ${url}`)
      console.log(`Data file: ${join(dataDir, 'cutlist.sqlite')}`)
      if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
        console.log('The API has no authentication; expose it only on a trusted network.')
      }
    })
    .catch((error) => {
      console.error(error)
      process.exit(1)
    })

  const shutdown = () => {
    app
      .close()
      .catch(() => undefined)
      .then(() => process.exit(0))
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
