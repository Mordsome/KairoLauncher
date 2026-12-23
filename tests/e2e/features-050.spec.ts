import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Screenshots of what's new in launcher 0.3.0 (for Kairo 0.5.0), at 1920 x 1080 with default settings: Home with
// Kairo and with Kairo Void selected (patch notes), the rail's labels, Addons (two switches, a preview) and Library.
// Runs only when KAIRO_FEATURE_SHOTS is set to the KairoAddons release folder (build/release), on an empty data
// folder, so nothing on this PC changes.

const ADDONS = process.env['KAIRO_FEATURE_SHOTS'] ?? ''
/** Optional: a folder with kairo-0.5.0.jar and kairo-void-0.5.0.jar, so the addons see Kairo 0.5.0 before it's out. */
const KAIRO = process.env['KAIRO_FEATURE_SHOTS_KAIRO'] ?? ''
const SHOTS = join('test-results', 'features-050')
const ZOOM = 1080 / 760
const DATA = mkdtempSync(join(tmpdir(), 'kairo-features-'))

let app: ElectronApplication
let page: Page

test.skip(!ADDONS || !existsSync(join(ADDONS, 'addons.json')), 'set KAIRO_FEATURE_SHOTS to the KairoAddons release folder')

async function shot(name: string) {
  await page.waitForTimeout(1200) // let crossfades and slides finish
  // Electron's own capture: the window's real pixels (Playwright's would be at CSS size, 1351 x 760).
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const image = await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()
    return image.toPNG().toString('base64')
  })
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(png, 'base64'))
}

/**
 * The window at 1920 x 1080. The launcher is a fixed 1280 x 760 design that the app zooms to fit the screen, so it is
 * zoomed to the full 1080 height (sharp, nothing cut) and centred, with its own background in the thin side margins.
 */
async function frame() {
  await app.evaluate(({ BrowserWindow }, zoom) => {
    const w = BrowserWindow.getAllWindows()[0]!
    w.setResizable(true)
    w.setAspectRatio(0)
    w.setMaximumSize(4000, 4000)
    w.setContentSize(1920, 1080)
    w.setPosition(0, 0)
    w.webContents.setZoomFactor(zoom)
  }, ZOOM)
  // Through the DOM, not a style tag: the launcher's CSP allows no inline styles.
  await page.evaluate(() => {
    const b = document.body.style
    b.display = 'grid'
    b.placeItems = 'center'
    b.height = '100vh'
    b.margin = '0'
    b.background = 'var(--bg)'
  })
  await page.waitForTimeout(500)
  const size = await page.evaluate(() => [Math.round(window.innerWidth * window.devicePixelRatio), Math.round(window.innerHeight * window.devicePixelRatio)])
  expect(size).toEqual([1920, 1080])
}

/** Somewhere off the launcher, so nothing shows a hover. */
async function away() {
  await page.mouse.move(1345, 380)
}

async function pick(edition: RegExp) {
  await page.getByRole('button', { name: 'Home', exact: true }).click()
  await page.getByRole('button', { name: /Choose what to play/ }).click()
  await page.getByRole('radio', { name: edition }).click()
}

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true })
  const env = Object.fromEntries(
    Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined && e[0] !== 'ELECTRON_RENDERER_URL')
  )
  app = await electron.launch({ args: ['.', `--user-data-dir=${DATA}`], env })
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await frame()
  // A copy of the real addons release stands in for Mordsome/KairoAddons (test builds only).
  const release = mkdtempSync(join(tmpdir(), 'kairo-features-addons-'))
  cpSync(ADDONS, release, { recursive: true })
  await app.evaluate((_, d) => {
    process.env['KAIRO_TEST_ADDONS_DIR'] = d
  }, release)
  await page.getByRole('button', { name: 'Continue with the offline dev account' }).click()
})

test.afterAll(async () => {
  await app?.close()
  rmSync(DATA, { recursive: true, force: true })
})

test('home: patch notes for each edition', async () => {
  await pick(/^Kairo, Minecraft/)
  await away()
  await expect(page.getByRole('complementary', { name: /^What's new in Kairo \d/ })).toBeVisible({ timeout: 20_000 })
  await shot('home_kairo_selected_patch_notes')
  await pick(/^Kairo Void, Minecraft/)
  await away()
  await expect(page.getByRole('complementary', { name: /^What's new in Kairo Void \d/ })).toBeVisible({ timeout: 20_000 })
  await shot('home_kairo_void_selected_patch_notes')
})

test('the rail: names on hover', async () => {
  await pick(/^Kairo, Minecraft/)
  for (const name of ['Home', 'Library', 'Addons', 'Settings']) {
    await page.getByRole('button', { name, exact: true }).hover()
    await expect(page.locator('.railbtn:hover .rail-label')).toHaveText(name)
    await shot(`sidebar_label_${name.toLowerCase()}`)
  }
  await away()
})

test('addons: two switches and a preview', async () => {
  if (KAIRO) {
    await app.evaluate((_, d) => {
      process.env['KAIRO_TEST_KAIRO_DIR'] = d
    }, KAIRO)
    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    await frame()
    await page.getByRole('button', { name: 'Continue with the offline dev account' }).click()
  }
  await pick(/^Kairo, Minecraft/)
  await page.getByRole('button', { name: 'Addons', exact: true }).click()
  await page.getByRole('button', { name: 'Check for updates' }).click()
  const row = (name: string) => page.locator('.addonrow').filter({ hasText: name })
  await expect(row('Plastic Menus')).toBeVisible({ timeout: 20_000 })
  await away()
  await shot('addons_list')

  await row('Plastic Menus').click()
  await expect(page.locator('.addon-preview img')).toBeVisible()
  await away()
  await shot('addons_preview_plastic_menus')
  await page.getByRole('button', { name: 'Install', exact: true }).click()
  await expect(page.getByRole('switch', { name: 'Plastic Menus in Kairo Void' })).toBeVisible({ timeout: 20_000 })
  await away()
  await shot('addons_two_switches_plastic_menus')

  await row('Animations').click()
  await page.getByRole('button', { name: 'Install', exact: true }).click()
  await expect(page.locator('.addon-switches')).toContainText('Built into Kairo Void', { timeout: 20_000 })
  await away()
  await shot('addons_animations_built_into_kairo_void')
})

test('library', async () => {
  await page.getByRole('button', { name: 'Library', exact: true }).click()
  await expect(page.locator('.librow').first()).toBeVisible()
  await page.locator('.librow').first().click()
  await away()
  await shot('library')
})
