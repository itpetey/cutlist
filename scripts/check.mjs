/**
 * Browser smoke test for the dev server.
 *
 *   npm run dev
 *   node scripts/check.mjs        # BASE_URL=... CHROME_PATH=... also accepted.
 *                                 # EXPECT_SERVER=1 additionally requires server sync.
 *
 * Uses an installed Chrome (override with CHROME_PATH) and writes screenshots
 * to the OS temp directory.
 */
import { chromium } from 'playwright-core'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const base = process.env.BASE_URL ?? 'http://localhost:5173'
const executablePath =
  process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const out = tmpdir()

const browser = await chromium.launch({ executablePath, headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 1100 }, colorScheme: 'light' })
page.on('dialog', (dialog) => dialog.accept())
const errors = []
page.on('pageerror', (error) => errors.push(error.message))
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(message.text())
})

const waitForPlan = () =>
  page.waitForFunction(
    () => !!document.querySelector('.stat.hero') && !document.querySelector('.progress-line'),
    null,
    { timeout: 120_000 },
  )

// --- handles and helpers, used throughout --------------------------------------
const tabCount = () => page.locator('.job-tab').count()
const okDots = () => page.locator('.job-tab .tab-dot.ok').count()
const projectSwitch = page.getByRole('button', { name: /^Projects:/ })
const projectRows = () => page.locator('.project-row').count()
const projectName = () => page.locator('.project-switcher-name').innerText()
const heroPrice = () => page.locator('.stat.hero .stat-value').innerText()
const planStatus = () => page.locator('.results-title .badge').textContent()

// The cutting setup belongs to the project: Setup, beside its name in the header, opens it.
const setupButton = page.getByRole('button', { name: 'Project setup', exact: true })
const setupDialog = page.getByRole('dialog', { name: 'Project setup' })
const kerf = setupDialog.getByLabel('Kerf or blade thickness in millimetres')
const openSetup = async () => {
  await setupButton.click()
  await setupDialog.waitFor()
}
const closeSetup = () => page.getByRole('button', { name: 'Done' }).click()

const profileRows = () => page.locator('.profile-row').count()
const profilePicker = page.getByRole('combobox', { name: 'Timber profile', exact: true })
const pickerLabel = () => profilePicker.evaluate((select) => select.options[select.selectedIndex].text)
// What a job cuts from, as its profile lists it.
const stockSummary = page.locator('.stock-summary li')
const newJob = page.getByRole('button', { name: 'New job' })
const newJobDialog = page.getByRole('dialog', { name: 'New job' })
const newJobProfile = newJobDialog.getByRole('combobox', { name: 'Timber profile for the new job' })
const jobName = newJobDialog.getByRole('textbox', { name: 'Job name' })
const profileName = page.getByRole('textbox', { name: 'Timber profile name' })
const thickness = page.getByLabel('Profile thickness in millimetres')
const width = page.getByLabel('Profile width in millimetres')
const species = page.getByLabel('Profile species or grade')
// Exact: the job panel also links to the page as "Manage timber profiles".
const profilesLink = page.getByRole('link', { name: 'Timber profiles', exact: true })
const profilesHeading = page.getByRole('heading', { name: 'Timber profiles', exact: true })
const openProfiles = async () => {
  await profilesLink.click()
  await page.waitForURL((url) => url.pathname === '/timber-profiles')
  await profilesHeading.waitFor()
}
const backToJobs = async () => {
  await page.getByRole('link', { name: /^Back to / }).click()
  await page.waitForURL((url) => url.pathname === '/')
}
const addProfile = () => page.getByRole('button', { name: 'New timber profile' }).click()
const waitForProfiles = (count) =>
  page.waitForFunction(
    (expected) => document.querySelectorAll('.profile-row').length === expected,
    count,
    { timeout: 5_000 },
  )

/** Types [name, numbers...] into each row of a table, adding rows until they all exist. */
async function typeRows(table, rows, addButton) {
  const body = page.locator(`${table} tbody tr`)
  for (const [index, values] of rows.entries()) {
    while ((await body.count()) <= index) {
      await page.getByRole('button', { name: addButton }).click()
    }
    const inputs = body.nth(index).getByRole('textbox')
    for (const [column, value] of values.entries()) {
      if (value !== '') await inputs.nth(column).fill(value)
    }
  }
}

// The app always saves to the browser first. With EXPECT_SERVER=1 the server must also be
// syncing (Docker or `npm start`); without it, e.g. plain `npm run dev`, it stays browser-only.
const expectServer = process.env.EXPECT_SERVER === '1'

await page.goto(base, { waitUntil: 'networkidle' })

// A first visit starts blank: no plan, no profiles, and one empty part row to type into.
await page.locator('.empty-state h2').waitFor({ timeout: 5_000 })
if (await page.locator('.stat.hero').count()) errors.push('A first visit should not show a plan.')
if ((await page.getByLabel('Length of part in millimetres').inputValue()) !== '0') {
  errors.push('A blank job came with a part length typed in.')
}
if ((await page.locator('.empty-state h2').innerText()) !== 'Start with a timber profile') {
  errors.push(
    `A job without a profile should say so, saw "${await page.locator('.empty-state h2').innerText()}".`,
  )
}
// A job cuts from its profile’s stock, so the job page has no stock table of its own.
if (await page.locator('.stock-rows').count()) errors.push('The job page should not have a stock table.')

// With no profile a job has no stock, so a new job offers to add one. That leads to the
// profiles page, where the stock is kept.
await newJob.click()
await newJobDialog.waitFor()
await newJobDialog.getByRole('button', { name: 'Add a timber profile' }).click()
await profilesHeading.waitFor()
if ((await profileRows()) !== 0) errors.push('A fresh install should start with no timber profiles.')

// Nothing is preloaded, so the test types in its own: a timber profile with the boards a
// shelving cut list could come from, and then the parts. Both of the job’s optimal plans
// are known, which the totals checked below rely on.
const typedStocks = [
  ['1.2 m offcut', '1200', '1.5', '4'],
  ['2.4 m pine', '2400', '9.9', ''],
  ['3.6 m pine', '3600', '13.9', ''],
  ['4.8 m pine', '4800', '17.5', ''],
  ['5.4 m pine', '5400', '20.6', ''],
]
const typedParts = [
  ['Side panel', '1800', '4'],
  ['Shelf', '900', '6'],
  ['Back rail', '1200', '4'],
  ['Spacer', '450', '8'],
  ['Cleat', '700', '2'],
]

await addProfile()
await thickness.fill('90')
await width.fill('45')
await species.fill('Pine')
// The name follows the size and species until it is typed over.
if ((await profileName.inputValue()) !== '90 × 45 Pine') {
  errors.push(`The profile name did not follow its size: "${await profileName.inputValue()}".`)
}
await typeRows('.stock-rows', typedStocks, 'Add stock length')
// A sixth row with nothing typed into it: a new row starts blank, and is not kept.
await page.getByRole('button', { name: 'Add stock length' }).click()
if ((await page.locator('.stock-rows tbody tr').count()) !== 6) {
  errors.push('Add stock length did not add a row to the profile.')
}
await page.getByRole('button', { name: 'Add profile' }).click()
await waitForProfiles(1)
if (!(await page.locator('.profile-row').first().innerText()).includes('5 stock sizes')) {
  errors.push('The new profile did not keep its five stock lengths, and only those.')
}

// The job had no stock until it selected the profile. Now it shows what it cuts from,
// for looking at only.
await backToJobs()
if (await page.locator('.stock-summary').count()) {
  errors.push('A job without a profile should show no stock.')
}
await profilePicker.selectOption({ label: '90 × 45 Pine · 90 × 45 mm' })
if ((await stockSummary.count()) !== 5) {
  errors.push(`The job should show its profile’s five stock lengths, saw ${await stockSummary.count()}.`)
}
if (await page.locator('.stock-summary input').count()) {
  errors.push('The stock shown on a job should be read-only.')
}
if (!(await stockSummary.first().innerText()).includes('1,200 mm')) {
  errors.push('The stock shown on a job does not list its lengths.')
}
await page.screenshot({ path: join(out, 'cutlist-job-profile.png'), fullPage: false })

await typeRows('.part-rows', typedParts, 'Add part')
await page.getByRole('button', { name: 'Optimise', exact: true }).click()
await waitForPlan()
await page.waitForFunction(
  (server) =>
    document
      .querySelector('.app-footer')
      ?.textContent?.includes(server ? 'sync to the Cutlist server' : 'saved in this browser only'),
  expectServer,
  { timeout: 15_000 },
)

const price = await heroPrice()
// The badge says whether the plan was proved optimal or is only the best found. A plan
// at all means the WASM solver ran: the app reports an error rather than using another engine.
const status = ((await planStatus()) ?? '').trim()
const tradeoff = ((await page.locator('.tradeoff-line').textContent()) ?? '').trim()
const shoppingTotal = await page.locator('.shop-total strong').innerText()
console.log(`plan: ${price} · ${status}`)
console.log(`trade-off: ${tradeoff}`)
console.log(`shopping list total: ${shoppingTotal}`)
if (!/Optimal|Best found/.test(status)) errors.push(`The plan’s status was not shown, saw "${status}".`)
if (!tradeoff) errors.push('The trade-off between the two plans was not shown.')
if (price !== shoppingTotal) errors.push('Plan total and shopping-list total differ.')
if ((await page.getByRole('button', { name: /^Solve all/ }).count()) > 0) {
  errors.push('Solve all should be gone: jobs are optimised one at a time.')
}
if ((await page.getByText('How the optimiser works').count()) > 0) {
  errors.push('The optimiser explainer should be gone.')
}
await page.screenshot({ path: join(out, 'cutlist-light.png'), fullPage: true })

await page.getByRole('tab', { name: 'Least waste' }).click()
const wastePrice = await heroPrice()
console.log(`least-waste plan: ${wastePrice}`)
await page.getByRole('tab', { name: 'Cheapest' }).click()

// The setup applies at once: changing the kerf marks the plan stale, then re-optimising
// clears it.
await openSetup()
if ((await kerf.inputValue()) !== '3') {
  errors.push(`A new project should start with a 3 mm kerf, saw ${await kerf.inputValue()}.`)
}
await kerf.fill('4')
await closeSetup()
await page.locator('.banner.warn').waitFor({ timeout: 5_000 })
await page.getByRole('button', { name: 'Re-optimise' }).click()
await waitForPlan()
if (await page.locator('.banner.warn').count()) errors.push('Stale banner survived re-optimise.')
await openSetup()
await kerf.fill('3')
await closeSetup()
await page.getByRole('button', { name: 'Optimise', exact: true }).click()
await waitForPlan()

await page.emulateMedia({ colorScheme: 'dark' })
await page.waitForTimeout(200)
await page.screenshot({ path: join(out, 'cutlist-dark.png'), fullPage: false })

await page.emulateMedia({ colorScheme: 'light', media: 'print' })
await page.waitForTimeout(200)
await page.screenshot({ path: join(out, 'cutlist-print.png'), fullPage: true })
await page.emulateMedia({ media: 'screen' })

// --- multiple jobs ---------------------------------------------------------
await page.getByRole('button', { name: 'Duplicate' }).click()
if ((await tabCount()) !== 2) errors.push('Duplicate did not create a second tab.')
if ((await okDots()) !== 2) errors.push('Duplicated job did not inherit its solved result.')
await page.getByRole('button', { name: 'Duplicate' }).click()
if ((await tabCount()) !== 3) errors.push('Second duplicate did not create a third tab.')

// The setup belongs to the project, not to one job: changing it marks every job out of
// date, and every job shows the change.
await openSetup()
await kerf.fill('4')
await closeSetup()
const staleTabs = await page.locator('.job-tab .tab-dot.stale').count()
console.log(`tabs after a setup change: ${await tabCount()}, out of date: ${staleTabs}`)
if (staleTabs !== 3) {
  errors.push(`Changing the project’s setup should mark all 3 jobs out of date, saw ${staleTabs}.`)
}
await page.locator('.job-tab .tab-main').nth(1).click()
await openSetup()
if ((await kerf.inputValue()) !== '4') {
  errors.push('Another job did not show the project’s changed setup.')
}
// The plans were cut with a 3 mm kerf. Putting that back makes them current again.
await kerf.fill('3')
await closeSetup()
if ((await okDots()) !== 3) errors.push('Restoring the setup did not make the plans current again.')

await page.locator('.job-tab .tab-main').first().click()
if ((await heroPrice()) !== '$75.50') {
  errors.push('Switching back to the first job lost its plan.')
}

// Rename, then reload and check that tabs, names and solved plans persist.
await page.locator('.workspace-actions').getByRole('button', { name: 'Rename' }).click()
const rename = page.getByRole('textbox', { name: /Rename/ })
await rename.fill('Renamed job')
await rename.press('Enter')
if ((await page.locator('.job-tab .tab-name').first().innerText()) !== 'Renamed job') {
  errors.push('Renaming a tab did not stick.')
}

await page.waitForTimeout(600)
await page.reload({ waitUntil: 'networkidle' })
await waitForPlan()
const persistedTabs = await tabCount()
const persistedDots = await okDots()
console.log(`after reload: tabs ${persistedTabs}, up-to-date ${persistedDots}`)
if (persistedTabs !== 3) errors.push(`Expected 3 tabs after reload, saw ${persistedTabs}.`)
if (persistedDots !== 3) errors.push(`Expected 3 solved tabs after reload, saw ${persistedDots}.`)
if ((await page.locator('.job-tab .tab-name').first().innerText()) !== 'Renamed job') {
  errors.push('Renamed tab did not persist.')
}
if ((await heroPrice()) !== '$75.50') {
  errors.push('Restored tab did not show its saved plan.')
}

// --- projects --------------------------------------------------------------
console.log(`project before rename: ${await projectName()}`)
await projectSwitch.click()
await page.getByRole('dialog', { name: 'Projects' }).waitFor()
if ((await projectRows()) !== 1) errors.push(`Expected 1 project, saw ${await projectRows()}.`)

await page.getByRole('button', { name: 'Rename Project 1' }).click()
const projectRename = page.getByRole('textbox', { name: 'Project name' })
await projectRename.fill('Smoke project')
await projectRename.press('Enter')
if ((await projectName()) !== 'Smoke project') {
  errors.push('Renaming the project did not update the switcher.')
}

await page.getByRole('button', { name: /Save current tabs as/ }).click()
const saveAs = page.getByRole('textbox', { name: 'New project name' })
await saveAs.fill('Copy project')
await page.getByRole('button', { name: 'Save project' }).click()
await page.waitForFunction(
  () => document.querySelector('.project-switcher-name')?.textContent === 'Copy project',
  null,
  { timeout: 5_000 },
)
if ((await tabCount()) !== 3) errors.push('Save-as project did not copy the job tabs.')
if ((await okDots()) !== 3) errors.push('Save-as project did not copy the solved plans.')

await projectSwitch.click()
await page.getByRole('dialog', { name: 'Projects' }).waitFor()
const twoProjects = await projectRows()
if (twoProjects !== 2) errors.push(`Expected 2 projects after save-as, saw ${twoProjects}.`)
await page.locator('.project-open').filter({ hasText: 'Smoke project' }).click()
if ((await projectName()) !== 'Smoke project') {
  errors.push('Opening a saved project did not restore it.')
}
if ((await tabCount()) !== 3) errors.push('Opening a project lost its job tabs.')

// Project library survives a restart.
await page.waitForTimeout(600)
await page.reload({ waitUntil: 'networkidle' })
await waitForPlan()
if ((await projectName()) !== 'Smoke project') errors.push('Project name did not persist.')
if ((await tabCount()) !== 3) errors.push('Project tabs did not persist.')
if ((await okDots()) !== 3) errors.push('Project solved plans did not persist.')

// Delete the copy, then create and open a blank project.
await projectSwitch.click()
await page.getByRole('dialog', { name: 'Projects' }).waitFor()
await page
  .locator('.project-row')
  .filter({ hasText: 'Copy project' })
  .getByRole('button', { name: /^Delete/ })
  .click()
if ((await projectRows()) !== 1) errors.push('Deleting a project did not remove it.')
await page.getByRole('button', { name: 'Close projects' }).click()

await projectSwitch.click()
await page.getByRole('button', { name: 'New project' }).click()
await page.locator('.empty-state h2').waitFor({ timeout: 5_000 })
if ((await tabCount()) !== 1) errors.push('New project should start with one blank tab.')
if (!/^Project/.test(await projectName())) {
  errors.push('New project did not get a default project name.')
}
await projectSwitch.click()
await page.getByRole('dialog', { name: 'Projects' }).waitFor()
await page.locator('.project-open').filter({ hasText: 'Smoke project' }).click()
if ((await projectName()) !== 'Smoke project') {
  errors.push('Switching back to the saved project failed.')
}
if ((await tabCount()) !== 3) errors.push('Switching back lost the saved tabs.')

// --- timber profiles ----------------------------------------------------------
// A job is cut from the stock of its profile, so the profile decides what can be
// bought. Changing the selection, or the profile’s stock, is a change to the job.
await openProfiles()
if ((await profileRows()) !== 1) errors.push(`Expected 1 timber profile, saw ${await profileRows()}.`)

// A second profile, named by hand, with a single stock length.
await addProfile()
await thickness.fill('140')
await width.fill('25')
await profileName.fill('Decking')
await page.getByLabel('Length of stock in millimetres').fill('3000')
await page.getByLabel('Price of stock in Australian dollars').fill('14.5')
await page.getByRole('button', { name: 'Add profile' }).click()
await waitForProfiles(2)
if (!(await page.locator('.profile-row', { hasText: 'Decking' }).innerText()).includes('1 stock size')) {
  errors.push('The new profile did not keep its stock length.')
}

// The page is a real address: a reload there lands on it, with the profiles.
await page.waitForTimeout(600)
await page.reload({ waitUntil: 'networkidle' })
await profilesHeading.waitFor()
if ((await profileRows()) !== 2) {
  errors.push(`Timber profiles did not survive a reload: saw ${await profileRows()}.`)
}
console.log(`profiles after reload: ${await page.locator('.profile-row .project-row-name').allInnerTexts()}`)
await page.screenshot({ path: join(out, 'cutlist-profiles.png'), fullPage: true })

// Back in the project. The first job was cut from the pine profile. Switching it to
// another profile changes its stock, so its plan is stale until it is switched back.
await backToJobs()
await page.locator('.job-tab .tab-main').first().click()
await waitForPlan()
await profilePicker.selectOption({ label: 'Decking · 140 × 25 mm' })
await page.locator('.job-tab').first().locator('.tab-dot.stale').waitFor({ timeout: 5_000 })
if ((await stockSummary.count()) !== 1) {
  errors.push('The job did not take its new profile’s stock.')
}
await profilePicker.selectOption({ label: '90 × 45 Pine · 90 × 45 mm' })
await page.locator('.job-tab').first().locator('.tab-dot.ok').waitFor({ timeout: 5_000 })

// A new job starts with the profile it is given, is named after it, and is solved
// from that profile’s stock: one 3 m board at $14.50 covers a single 1 m part.
await newJob.click()
await newJobDialog.waitFor()
await newJobProfile.selectOption({ label: 'Decking · 140 × 25 mm' })
if ((await jobName.inputValue()) !== 'Decking') {
  errors.push(`A new job was not named after its profile: "${await jobName.inputValue()}".`)
}
await newJobDialog.getByRole('button', { name: 'Create job' }).click()
await page.locator('.empty-state h2').waitFor({ timeout: 5_000 })
if ((await tabCount()) !== 4) errors.push('New job did not create a fourth tab.')
if ((await page.locator('.job-tab .tab-name').last().innerText()) !== 'Decking') {
  errors.push('The new tab was not named after its profile.')
}
if ((await pickerLabel()) !== 'Decking · 140 × 25 mm') {
  errors.push(`The new job did not select its profile: "${await pickerLabel()}".`)
}
await page.getByLabel('Length of part in millimetres').fill('1000')
await page.getByRole('button', { name: 'Optimise', exact: true }).click()
await waitForPlan()
const deckPrice = await heroPrice()
if (deckPrice !== '$14.50') {
  errors.push(`A job should be solved from its profile’s stock: expected $14.50, saw ${deckPrice}.`)
}

// Both profiles are in use, and the page says so: the pine one by the first job and its
// two duplicates, the decking one by the new job.
await openProfiles()
const pineRow = page.locator('.profile-row', { hasText: '90 × 45 Pine' })
const deckingRow = page.locator('.profile-row', { hasText: 'Decking' })
if (!(await pineRow.innerText()).includes('Used by 3 jobs')) {
  errors.push(`The pine profile should be used by 3 jobs: "${await pineRow.innerText()}".`)
}
if (!(await deckingRow.innerText()).includes('Used by 1 job')) {
  errors.push(`The decking profile should be used by 1 job: "${await deckingRow.innerText()}".`)
}

// The profile’s stock is the job’s stock: a price edited here is what the job pays.
// The size changes too, everywhere the profile is named.
await page.getByRole('button', { name: 'Edit Decking' }).click()
await page.getByLabel('Price of stock in Australian dollars').fill('15.5')
await width.fill('30')
await page.getByRole('button', { name: 'Save changes' }).click()
await page.waitForFunction(() => !document.querySelector('.profile-row.editing'), null, { timeout: 5_000 })
if (!(await page.locator('.profile-row', { hasText: 'Decking' }).innerText()).includes('140 × 30 mm')) {
  errors.push('Editing a profile did not change its size.')
}
await backToJobs()
// The decking job is out of date, and re-optimising uses the new price.
await page.locator('.job-tab').last().locator('.tab-dot.stale').waitFor({ timeout: 5_000 })
await page.getByRole('button', { name: 'Re-optimise' }).click()
await waitForPlan()
const dearer = await heroPrice()
if (dearer !== '$15.50') {
  errors.push(`A profile’s new price did not reach its job: expected $15.50, saw ${dearer}.`)
}
if ((await pickerLabel()) !== 'Decking · 140 × 30 mm') {
  errors.push(`The job did not show its profile’s new size: "${await pickerLabel()}".`)
}

// A profile deleted while a job uses it: the job says so, and has no stock until
// it selects another.
await openProfiles()
await addProfile()
await thickness.fill('200')
await width.fill('50')
await page.getByRole('button', { name: 'Add profile' }).click()
await waitForProfiles(3)
await backToJobs()
await profilePicker.selectOption({ label: '200 × 50 · 200 × 50 mm' })
if (await page.locator('.stock-summary').count()) {
  errors.push('A profile with no stock lengths should give its job none.')
}
await openProfiles()
await page.getByRole('button', { name: 'Delete 200 × 50' }).click()
await waitForProfiles(2)
await backToJobs()
if ((await pickerLabel()) !== 'Deleted profile') {
  errors.push(`A job whose profile was deleted should say so: "${await pickerLabel()}".`)
}
if (await page.locator('.stock-summary').count()) {
  errors.push('A job whose profile was deleted should show no stock.')
}
await profilePicker.selectOption({ label: 'No timber profile' })

await page.locator('.job-tab').last().getByRole('button', { name: /^Close / }).click()
if ((await tabCount()) !== 3) errors.push('Closing the new tab did not remove it.')

// --- mobile ---------------------------------------------------------------
// Typing a job and pressing Optimise on a phone scrolls down to the results.
await page.setViewportSize({ width: 390, height: 844 })
await newJob.click()
await newJobDialog.waitFor()
// A new job opens on a profile: the active job’s.
if ((await newJobProfile.locator('option:checked').innerText()) === 'No timber profile') {
  errors.push('The new job dialog should open with a timber profile selected.')
}
// A job can also start without one; it then gets the next free "Job n" name, and no stock.
await newJobProfile.selectOption({ label: 'No timber profile' })
if (!/^Job \d+$/.test(await jobName.inputValue())) {
  errors.push(`A job with no profile should get a "Job n" name, saw "${await jobName.inputValue()}".`)
}
// This one cuts from the pine profile, so a part is all it needs.
await newJobProfile.selectOption({ label: '90 × 45 Pine · 90 × 45 mm' })
await newJobDialog.getByRole('button', { name: 'Create job' }).click()
await page.getByLabel('Length of part in millimetres').fill('1000')
await page.getByRole('button', { name: 'Optimise', exact: true }).click()
await waitForPlan()
await page.waitForTimeout(700)
const scrollY = await page.evaluate(() => Math.round(window.scrollY))
if (scrollY < 200) errors.push('Mobile view did not scroll to the results.')
console.log(`mobile scroll after solve: ${scrollY}px, tabs: ${await tabCount()}`)
await page.screenshot({ path: join(out, 'cutlist-mobile.png'), fullPage: false })

// The setup is reached from an icon alone on a phone, and still shows the project's values.
await openSetup()
if ((await kerf.inputValue()) !== '3') {
  errors.push(`The mobile setup did not show the project’s kerf, saw ${await kerf.inputValue()}.`)
}
await closeSetup()
await setupDialog.waitFor({ state: 'detached' })

await projectSwitch.click()
await page.getByRole('dialog', { name: 'Projects' }).waitFor()
if ((await projectRows()) < 2) errors.push('Mobile projects dialog did not list projects.')
if ((await page.locator('.profile-row').count()) !== 0) {
  errors.push('The project manager should no longer list profiles.')
}
await page.getByRole('button', { name: 'Close projects' }).click()

// The navigation works on a phone too, where the profiles link is its icon alone.
await openProfiles()
if ((await profileRows()) !== 2) errors.push('The mobile profiles page did not list the profiles.')
await page.screenshot({ path: join(out, 'cutlist-mobile-profiles.png'), fullPage: false })
await page.getByRole('link', { name: 'Jobs', exact: true }).click()
await page.waitForURL((url) => url.pathname === '/')
await page.locator('.job-tab .tab-main').first().waitFor()

console.log(`screenshots: ${out}`)
await browser.close()

if (errors.length > 0) {
  console.error('\nSmoke test failed:')
  for (const error of errors) console.error(` - ${error}`)
  process.exitCode = 1
} else {
  console.log('Smoke test passed.')
}
