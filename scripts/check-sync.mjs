/**
 * Two-device sync check against a running server.
 *
 *   docker compose down -v && docker compose up -d --build   # start from an empty server
 *   node scripts/check-sync.mjs                               # BASE_URL=... CHROME_PATH=... also accepted
 *
 * Uses an installed Chrome and three independent browser profiles to check
 * that a fresh device adopts the server's library without writing to it, that
 * a real conflict keeps both versions, and that a later device sees the result.
 * It needs the server to start empty, since it asserts exact project lists.
 */
import { chromium } from 'playwright-core'

const base = process.env.BASE_URL ?? 'http://localhost:8787'
const executablePath =
  process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const errors = []

const browser = await chromium.launch({ executablePath, headless: true })

/** A device: its own browser profile, so it starts with empty browser storage. */
async function openDevice(label) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  const page = await context.newPage()
  const writes = []
  page.on('dialog', (dialog) => dialog.accept())
  page.on('pageerror', (error) => errors.push(`${label}: ${error.message}`))
  page.on('console', (message) => {
    // A 412 is how the server reports a stale revision; it is expected during a conflict.
    if (message.type() === 'error' && !message.text().includes('412')) {
      errors.push(`${label}: ${message.text()}`)
    }
  })
  page.on('response', (response) => {
    if (response.url().includes('/api/') && response.request().method() === 'PUT') writes.push(response.status())
  })
  await page.goto(base, { waitUntil: 'networkidle' })
  await page.waitForFunction(
    () => document.querySelector('.app-footer')?.textContent?.includes('sync to the Cutlist server'),
    null,
    { timeout: 15_000 },
  )
  return { context, page, writes }
}

const settle = (page) => page.waitForTimeout(2000)
const switcher = (page) => page.locator('.project-switcher-name').innerText()

async function listProjects(page) {
  await page.getByRole('button', { name: /^Projects:/ }).click()
  await page.getByRole('dialog', { name: 'Projects' }).waitFor()
  return page.locator('.project-row .project-row-name').allInnerTexts()
}

async function renameProject(page, from, to) {
  await page.getByRole('button', { name: /^Projects:/ }).click()
  await page.getByRole('dialog', { name: 'Projects' }).waitFor()
  await page.getByRole('button', { name: `Rename ${from}`, exact: true }).click()
  const input = page.getByRole('textbox', { name: 'Project name' })
  await input.fill(to)
  await input.press('Enter')
  await page.getByRole('button', { name: 'Close projects' }).click()
}

const expectList = (label, actual, expected) => {
  console.log(`${label}: ${JSON.stringify(actual)}`)
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    errors.push(`${label}: expected ${JSON.stringify(expected)}, saw ${JSON.stringify(actual)}.`)
  }
}

// --- a first device creates the shared library --------------------------------
const a = await openDevice('A')
await settle(a.page)
await renameProject(a.page, 'Project 1', 'Shared')
await settle(a.page)
console.log(`A renamed its starter project to: ${await switcher(a.page)}`)

// --- a second, fresh device adopts it ------------------------------------------
// Its own untouched starter project gives way to the server's, and it writes nothing.
const b = await openDevice('B')
await b.page.waitForFunction(
  () => document.querySelector('.project-switcher-name')?.textContent === 'Shared',
  null,
  { timeout: 15_000 },
)
await settle(b.page)
expectList('B project list', await listProjects(b.page), ['Shared'])
await b.page.getByRole('button', { name: 'Close projects' }).click()
if (b.writes.length !== 0) errors.push(`A fresh device wrote to the server: ${b.writes.join(', ')}.`)

// --- both devices edit the same project ----------------------------------------
// A's edit syncs first. B still holds the old revision, so its edit is refused
// and kept as a recovered copy next to the server's version.
await renameProject(a.page, 'Shared', 'From A')
await settle(a.page)
await renameProject(b.page, 'Shared', 'From B')
await b.page.waitForFunction(
  () => document.querySelector('.project-switcher-name')?.textContent === 'From A',
  null,
  { timeout: 15_000 },
)
await settle(b.page)
await b.page.getByRole('button', { name: /^Projects:/ }).click()
await b.page.getByRole('dialog', { name: 'Projects' }).waitFor()
expectList('B project list after the conflict', await b.page.locator('.project-row .project-row-name').allInnerTexts(), [
  'From A',
  'From B (recovered)',
])
const notice = await b.page.locator('.modal-body .banner:not(.warn)').allInnerTexts()
if (!notice.some((text) => text.includes('kept as “From B (recovered)”'))) {
  errors.push(`B was not told about the recovered copy: ${JSON.stringify(notice)}.`)
}
await b.page.getByRole('button', { name: 'Close projects' }).click()

// --- an edit without a conflict creates no copy --------------------------------
await renameProject(a.page, 'From A', 'From A again')
await settle(a.page)
expectList('A project list after a plain edit', await listProjects(a.page), ['From A again'])
await a.page.getByRole('button', { name: 'Close projects' }).click()

// --- a third device sees the server's state ------------------------------------
const c = await openDevice('C')
expectList('C project list', await listProjects(c.page), ['From A again', 'From B (recovered)'])
await c.page.getByRole('button', { name: 'Close projects' }).click()

const state = await (await fetch(`${base}/api/state`)).json()
console.log(
  `server: ${state.projects.map((project) => `${project.name} (rev ${project.revision})`).join(' | ')}`,
)
if (state.projects.some((project) => project.workspace.tabs.length !== 1)) {
  errors.push('A project lost its job tabs.')
}

for (const { context } of [a, b, c]) await context.close()
await browser.close()

if (errors.length > 0) {
  console.error('\nSync check failed:')
  for (const error of errors) console.error(` - ${error}`)
  process.exitCode = 1
} else {
  console.log('Sync check passed.')
}
