import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import type { LauncherSettings } from '../../src/shared/api'
import { join } from 'node:path'
import { addonRelease } from '../helpers/addonRelease'

// Walks through every screen of the built app (mock data), saves a
// screenshot of each, and fails on any console error or CSP violation.
// It runs on an empty data folder, so accounts, settings and installs on
// this PC don't change what it sees, and it never changes them.

const SHOTS = join('test-results', 'screens')
mkdirSync(SHOTS, { recursive: true })
const DATA = mkdtempSync(join(tmpdir(), 'kairo-screens-'))

let app: ElectronApplication
let page: Page
const problems: string[] = []
/** The settings this PC had before the run; put back at the end. */
let savedSettings: LauncherSettings | null = null

async function shot(name: string) {
  await page.waitForTimeout(900) // let crossfades and slides finish
  await page.screenshot({ path: join(SHOTS, `${name}.png`) })
}

test.beforeAll(async () => {
  // Run the built UI, never a dev server.
  const env = Object.fromEntries(
    Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined && e[0] !== 'ELECTRON_RENDERER_URL')
  )
  app = await electron.launch({ args: ['.', `--user-data-dir=${DATA}`], env })
  page = await app.firstWindow()
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') problems.push(`${m.type()}: ${m.text()}`)
  })
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  await page.waitForLoadState('domcontentloaded')
  // Start from the default settings, so a saved selection can't change what the tests see.
  savedSettings = await page.evaluate(() => window.kairo.settings.get())
  await page.evaluate(() =>
    window.kairo.settings.set({
      memoryGB: 4,
      customJava: false,
      javaPath: '',
      fullscreen: false,
      hideWhilePlaying: true,
      showSnapshots: false,
      matchTheme: true,
      autoUpdate: true,
      voidWarningSeen: false,
      background: { kind: 'pixels', trailSize: 50, trailStrength: 'normal', hoverWaves: true, clickRipple: true, fit: 'fill', dim: 35, blur: 0, pixelsOnTop: true, separateVoid: false },
      showPatchNotes: true,
      sharedMinecraft: false,
      reduceMotion: false,
      homeLayout: 'classic',
      lastSelection: null
    })
  )
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
})

test.afterAll(async () => {
  if (savedSettings) {
    await page.waitForTimeout(500) // let a pending save land first
    await page.evaluate((s) => window.kairo.settings.set(s), savedSettings).catch(() => undefined)
  }
  await app?.close()
  rmSync(DATA, { recursive: true, force: true })
})

test('renderer is locked down', async () => {
  expect(page.url()).toBe('kairo://app/index.html')
  const exposed = await page.evaluate(() => ({
    require: typeof (globalThis as Record<string, unknown>)['require'],
    process: typeof (globalThis as Record<string, unknown>)['process'],
    api: Object.keys(window.kairo).sort()
  }))
  expect(exposed).toEqual({ require: 'undefined', process: 'undefined', api: ['addons', 'app', 'auth', 'background', 'game', 'installs', 'kairo', 'loaders', 'mods', 'settings', 'window'] })

  // The main process rejects malformed play requests.
  const bad = await page.evaluate(() =>
    window.kairo.game
      .play({ target: { kind: 'vanilla', mc: '../../evil' }, memoryGB: 4, javaPath: null, fullscreen: false, hideWhilePlaying: false })
      .then(
        () => 'accepted',
        () => 'rejected'
      )
  )
  expect(bad).toBe('rejected')
  problems.length = 0 // the rejected call logs an IPC error on purpose

  const prefs = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]!
    // Undocumented but present at runtime; reports the preferences the page really got.
    const contents = w.webContents as unknown as { getLastWebPreferences(): Electron.WebPreferences }
    const p = contents.getLastWebPreferences()
    return { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration, size: w.getContentSize() }
  })
  expect(prefs.sandbox).toBe(true)
  expect(prefs.contextIsolation).toBe(true)
  expect(prefs.nodeIntegration).toBe(false)
  // 1280x760, or scaled down proportionally on small screens.
  const [w = 0, h = 0] = prefs.size
  expect(Math.abs(w / h - 1280 / 760)).toBeLessThan(0.01)
  expect(w).toBeLessThanOrEqual(1280)

  // Remote content is blocked in the renderer.
  const remote = await page.evaluate(() =>
    fetch('https://example.com/').then(
      () => 'loaded',
      () => 'blocked'
    )
  )
  expect(remote).toBe('blocked')
  problems.length = 0 // the blocked fetch above logs a CSP error on purpose

  // Off-list links are refused by the main process.
  expect(await page.evaluate(() => window.kairo.app.openExternal('https://example.com/'))).toBe(false)
  expect(await page.evaluate(() => window.kairo.app.openExternal('http://github.com/Mordsome/'))).toBe(false)
})

test('main process only reaches allowed services, over HTTPS', async () => {
  const result = await app.evaluate(async () => {
    const tryFetch = (url: string) =>
      fetch(url, { method: 'HEAD' }).then(
        (r) => `ok ${r.status}`,
        (e: { cause?: { message?: string }; message?: string }) => `blocked: ${e.cause?.message ?? e.message}`
      )
    return {
      other: await tryFetch('https://example.com/'),
      plainHttp: await tryFetch('http://piston-meta.mojang.com/mc/game/version_manifest_v2.json'),
      mojang: await tryFetch('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'),
      otherGitHubRepo: await tryFetch('https://api.github.com/repos/torvalds/linux/releases'),
      otherGitHubPage: await tryFetch('https://github.com/torvalds'),
      kairoReleases: await tryFetch('https://api.github.com/repos/Mordsome/Kairo/releases?per_page=1'),
      skin: await tryFetch('https://textures.minecraft.net/texture/31f477eb1a7beee631c2ca64d06f8f68fa93a3386d04452ab27f43acdf1b60cb'),
      skinServerElsewhere: await tryFetch('https://textures.minecraft.net/'),
      // Allowed address that redirects somewhere that isn't (codeload.github.com): the hop is refused.
      redirectOffList: await tryFetch('https://api.github.com/repos/Mordsome/Kairo/tarball')
    }
  })
  expect(result.other).toMatch(/^blocked: Refused to connect to example\.com/)
  expect(result.plainHttp).toMatch(/^blocked/)
  expect(result.mojang).toBe('ok 200')
  expect(result.otherGitHubRepo).toMatch(/^blocked/)
  expect(result.otherGitHubPage).toMatch(/^blocked/)
  expect(result.kairoReleases).toBe('ok 200')
  expect(result.skin).toBe('ok 200')
  expect(result.skinServerElsewhere).toMatch(/^blocked/)
  expect(result.redirectOffList).toMatch(/^blocked: Refused to connect to codeload\.github\.com/)
})

test("the updater's own network only reaches Mordsome on GitHub", async () => {
  const result = await app.evaluate(async ({ session }) => {
    const ses = session.fromPartition('electron-updater', { cache: false })
    const get = (url: string) =>
      ses.fetch(url, { method: 'HEAD' }).then(
        (r) => `ok ${r.status}`,
        () => 'blocked'
      )
    return {
      kairo: await get('https://github.com/Mordsome/Kairo/releases.atom'),
      otherRepo: await get('https://github.com/electron/electron/releases.atom'),
      otherSite: await get('https://example.com/'),
      plainHttp: await get('http://github.com/Mordsome/Kairo/releases.atom')
    }
  })
  expect(result).toEqual({ kairo: 'ok 200', otherRepo: 'blocked', otherSite: 'blocked', plainHttp: 'blocked' })
})

test('sign-in: Microsoft page, browser hand-back, errors, cancel', async () => {
  await expect(page.getByRole('heading', { name: 'Welcome to Kairo' })).toBeVisible()
  await shot('01-sign-in')

  // Catch the page the launcher would open in the browser instead of opening it.
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { signInUrls: string[] }
    g.signInUrls = []
    ;(shell as { openExternal: (url: string) => Promise<void> }).openExternal = async (url: string) => {
      g.signInUrls.push(url)
    }
  })
  const lastUrl = async (count: number) => {
    await expect.poll(() => app.evaluate(() => (globalThis as unknown as { signInUrls: string[] }).signInUrls.length)).toBe(count)
    const urls = await app.evaluate(() => (globalThis as unknown as { signInUrls: string[] }).signInUrls)
    return new URL(urls[urls.length - 1]!)
  }
  const backToLauncher = (url: URL, query: string) =>
    fetch(`${url.searchParams.get('redirect_uri')!.replace('localhost', '127.0.0.1')}/?${query}&state=${encodeURIComponent(url.searchParams.get('state')!)}`)

  await page.getByRole('button', { name: 'Sign in with Microsoft' }).click()
  await expect(page.getByRole('heading', { name: 'Finish in your browser' })).toBeVisible()
  await shot('02-sign-in-wait')
  let url = await lastUrl(1)
  expect(url.origin + url.pathname).toBe('https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize')
  expect(url.searchParams.get('client_id')).toBe('c86421b8-05da-4075-9d21-27f26fc61712')
  expect(url.searchParams.get('code_challenge_method')).toBe('S256')
  expect(url.searchParams.get('code_challenge')).toMatch(/^[\w-]{43}$/)
  expect(url.searchParams.get('scope')).toContain('XboxLive.signin')
  expect(url.searchParams.get('redirect_uri')).toMatch(/^http:\/\/localhost:\d+$/)

  // The player says no on Microsoft's page.
  await backToLauncher(url, 'error=access_denied')
  await expect(page.getByRole('heading', { name: 'Sign-in cancelled' })).toBeVisible()
  await shot('03-sign-in-cancelled')

  // A code Microsoft doesn't accept: the real token endpoint answers, and the launcher shows an error.
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('heading', { name: 'Finish in your browser' })).toBeVisible()
  url = await lastUrl(2)
  await backToLauncher(url, 'code=not-a-real-code')
  await expect(page.getByRole('alert')).toBeVisible({ timeout: 20_000 })
  await shot('03b-sign-in-error')

  // Cancel in the launcher goes straight back.
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('heading', { name: 'Finish in your browser' })).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('button', { name: 'Sign in with Microsoft' })).toBeVisible()

  // Nothing got saved by any of that.
  expect((await page.evaluate(() => window.kairo.auth.state())).accounts).toEqual([])

  await page.getByRole('button', { name: 'Continue with the offline dev account' }).click()
  await expect(page.getByRole('heading', { name: 'Kairo', exact: true })).toBeVisible()
  await expect(page.getByRole('status')).toContainText('Offline dev account')
  await shot('04-home-kairo')
})

/** Makes an install through Library > New install, the way a player does. */
async function newInstall(kind: RegExp, mc?: string, name?: string) {
  await page.getByRole('button', { name: 'Library' }).click()
  await page.getByRole('button', { name: 'New install', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New install' })
  await dialog.getByRole('radio', { name: kind }).click()
  if (mc) await dialog.getByRole('radio', { name: mc, exact: true }).click()
  if (name) await dialog.getByRole('textbox', { name: 'Name' }).fill(name)
  await dialog.getByRole('button', { name: /^Create / }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click()
}

test('picker: your installs, and New install', async () => {
  await page.getByRole('button', { name: /Choose what to play/ }).click()
  const kairo = page.getByRole('radio', { name: /^Kairo, Minecraft/ })
  await expect(kairo).toBeFocused()
  await expect(kairo).toHaveAttribute('aria-checked', 'true')
  await shot('05-picker-kairo')
  // Pointing at a Void install previews the Void look.
  await page.getByRole('radio', { name: /^Kairo Void, Minecraft/ }).hover()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'void')
  await shot('06-picker-void')
  await kairo.hover()
  await expect(page.getByRole('button', { name: /^New install Kairo/ })).toBeVisible()
  // Only the clients that are out are offered.
  await expect(page.locator('.pick-soon')).toHaveCount(0)
  // Arrow keys move between installs; Escape goes back.
  await kairo.focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('radio', { name: /^Kairo Void, Minecraft/ })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: /Choose what to play/ })).toBeFocused()
})

test('New install: every kind, live versions, Modrinth extras, Forge and OptiFine hand-off', async () => {
  await page.getByRole('button', { name: 'Library' }).click()
  await page.getByRole('button', { name: 'New install', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New install' })
  // Kairo: its own version list.
  await expect(dialog.getByRole('radio', { name: '26.4 (newest)', exact: true })).toHaveAttribute('aria-checked', 'true')
  await expect(dialog.getByRole('radio', { name: '26.3', exact: true })).toBeVisible()
  await shot('13-new-install-kairo')
  // Fabric: versions live from Fabric, extras from Modrinth.
  await dialog.getByRole('radio', { name: /^Fabric/ }).click()
  await dialog.getByRole('radio', { name: '1.20.1', exact: true }).click()
  await expect(dialog.getByRole('checkbox', { name: /^Sodium/ })).toBeVisible({ timeout: 20_000 })
  await expect(dialog.getByRole('button', { name: 'Create Fabric 1.20.1' })).toBeVisible()
  await shot('13b-new-install-fabric')
  await dialog.getByRole('radio', { name: /^Forge/ }).click()
  await expect(dialog.getByRole('button', { name: "Open Forge's download page" })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Choose the downloaded file' })).toBeVisible()
  await expect(dialog.getByText(/Forge asks to be downloaded from its own site/)).toBeVisible()
  await dialog.getByRole('radio', { name: /^OptiFine/ }).click()
  await expect(dialog.getByRole('button', { name: 'Open optifine.net' })).toBeVisible()
  // Plain Minecraft: Mojang's live list, every release from 1.8.
  await dialog.getByRole('radio', { name: /^Minecraft Plain/ }).click()
  await dialog.getByRole('button', { name: 'More…' }).click()
  await expect(dialog.getByRole('radio', { name: '1.8', exact: true })).toBeVisible()
  await dialog.getByRole('radio', { name: /^Modpack/ }).click()
  await expect(dialog.getByRole('button', { name: 'Choose a modpack file' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})

test('Kairo: any number of installs, and the real release', async () => {
  const before = (await page.evaluate(() => window.kairo.installs.list())).length
  await newInstall(/^Kairo Glass/, undefined, 'Kairo PvP')
  const list = await page.evaluate(() => window.kairo.installs.list())
  expect(list).toHaveLength(before + 1)
  const pvp = list.find((i) => i.name === 'Kairo PvP')!
  expect(pvp.kairo).toEqual({ edition: 'kairo', keepUpdated: true, version: null })
  await expect(page.getByRole('heading', { name: 'Kairo PvP', level: 2 })).toBeVisible()
  // Kairo's files are its own; a Kairo install can still take mods.
  await page.getByRole('button', { name: 'More for Kairo PvP' }).click()
  const pvpMenu = page.getByRole('menu', { name: 'More for Kairo PvP' })
  await expect(pvpMenu.getByRole('menuitem', { name: 'Mods' })).toBeVisible()
  await expect(pvpMenu.getByRole('menuitem', { name: 'Change version' })).toHaveCount(0)
  await pvpMenu.getByRole('menuitem', { name: 'Delete' }).click()
  await page.getByRole('button', { name: /^Move to/ }).click()
  await expect.poll(() => page.evaluate(() => window.kairo.installs.list().then((l) => l.length))).toBe(before)

  // Read from GitHub: the newest release that has both jars and SHA256SUMS.txt.
  const latest = await page.evaluate(() => window.kairo.kairo.status().then((s) => s.latest?.version))
  expect(latest).toMatch(/^\d+\.\d+/)
  await page.getByRole('button', { name: 'Home' }).click()
  // Patch notes on Home: plain text from that release, and a link to its page.
  const notes = page.getByRole('complementary', { name: `What's new in Kairo ${latest}` })
  await expect(notes).toBeVisible()
  expect(await notes.locator('li, .notes-empty').count()).toBeGreaterThan(0)
  // A release that isn't out yet can be tested from a folder (KAIRO_TEST_KAIRO_DIR); it has no page to open.
  if (!process.env['KAIRO_TEST_KAIRO_DIR']) {
    await app.evaluate(({ shell }) => {
      const g = globalThis as unknown as { opened: string[] }
      g.opened = []
      ;(shell as { openExternal: (url: string) => Promise<void> }).openExternal = async (url: string) => void g.opened.push(url)
    })
    await notes.getByRole('button', { name: 'Read the full notes' }).click()
    await expect
      .poll(() => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened))
      .toEqual([expect.stringMatching(/^https:\/\/github\.com\/Mordsome\/Kairo\/releases\//)])
  }
  await shot('04b-home-patch-notes')

  // The rail's buttons show their names on hover.
  await page.getByRole('button', { name: 'Library' }).hover()
  await expect(page.locator('.railbtn:hover .rail-label')).toHaveText('Library')
  await page.waitForTimeout(250)
  await shot('04c-rail-label')
  await page.mouse.move(700, 400)

  // The switch in Settings hides it.
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('tab', { name: 'Launcher' }).click()
  await page.getByRole('switch', { name: 'Show Kairo patch notes on Home' }).click()
  await page.getByRole('button', { name: 'Home' }).click()
  await expect(notes).toHaveCount(0)
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('switch', { name: 'Show Kairo patch notes on Home' }).click()
  await page.getByRole('button', { name: 'Home' }).click()
  await expect(notes).toBeVisible()
})

test('Kairo: a 26.3 install can get a 26.4 copy, and stays as it is', async () => {
  const before = (await page.evaluate(() => window.kairo.installs.list())).length
  await newInstall(/^Kairo Glass/, '26.3', 'My server')
  const id = await page.evaluate(() => window.kairo.installs.list().then((l) => l.find((i) => i.name === 'My server')!.id))
  // An install that is already on the newest isn't offered one.
  await page.getByRole('button', { name: /^Kairo 26\.4/ }).click()
  await page.getByRole('button', { name: 'More for Kairo', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: /^Make a/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /^My server 26\.3/ }).click()
  await page.getByRole('button', { name: 'More for My server' }).click()
  await shot('16j-library-copy-menu')
  await page.getByRole('menuitem', { name: 'Make a 26.4 copy' }).click()
  const dialog = page.getByRole('dialog', { name: 'Make a 26.4 copy' })
  await expect(dialog.getByRole('switch', { name: 'Copy my worlds too' })).toHaveAttribute('aria-checked', 'false')
  await shot('16k-library-copy')
  await dialog.getByRole('button', { name: 'Make the copy' }).click()
  await expect(dialog).toHaveCount(0)
  const list = await page.evaluate(() => window.kairo.installs.list())
  expect(list).toHaveLength(before + 2)
  expect(list.find((i) => i.id === id)!.mc).toBe('26.3')
  const copy = list.find((i) => i.id !== id && i.name.startsWith('My server'))!
  expect(copy.mc).toMatch(/^26\.4/)
  await shot('16l-library-copied')
  for (const name of [copy.name, 'My server']) {
    await page.getByRole('button', { name: new RegExp(`^${name} 26`) }).click()
    await page.getByRole('button', { name: `More for ${name}`, exact: true }).click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    await page.getByRole('button', { name: /^Move to/ }).click()
    await expect(page.getByRole('button', { name: new RegExp(`^${name} 26`) })).toHaveCount(0)
  }
  expect(await page.evaluate(() => window.kairo.installs.list().then((l) => l.length))).toBe(before)
})

test('library', async () => {
  await page.getByRole('button', { name: 'Library' }).click()
  await expect(page.getByRole('heading', { name: 'Library' })).toBeVisible()
  await page.getByRole('button', { name: /^Kairo 26\.4/ }).click()
  await shot('16-library')
})

/** Picks an item from an install's ⋯ menu in the Library. */
async function more(name: string, item: string): Promise<void> {
  await page.getByRole('button', { name: `More for ${name}` }).click()
  await page.getByRole('menu', { name: `More for ${name}` }).getByRole('menuitem', { name: item, exact: true }).click()
}

/** A Library row by install name and version. */
const row = (name: string) => page.locator('.librow').filter({ has: page.locator('.librow-name').getByText(name, { exact: true }) })

test('library: rename, duplicate, change version, logs, delete', async () => {
  // Deleted folders are removed for real instead of filling this PC's Recycle Bin.
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { trashed: string[] }
    g.trashed = []
    ;(shell as { trashItem: (path: string) => Promise<void> }).trashItem = async (path: string) => {
      g.trashed.push(path)
      const fs = process.getBuiltinModule('node:fs')
      fs.rmSync(path, { recursive: true, force: true })
    }
  })
  const before = await page.evaluate(() => window.kairo.installs.list().then((l) => l.map((i) => i.id)))

  // Make a Fabric install from the builder (nothing downloads until Play).
  await newInstall(/^Fabric/, '1.20.1')
  const made = await page.evaluate((ids) => window.kairo.installs.list().then((l) => l.find((i) => !ids.includes(i.id))!), before)
  expect(made.loader).toBe('fabric')

  await page.getByRole('button', { name: 'Library' }).click()
  await row(made.name).click()
  await expect(page.getByRole('heading', { name: made.name, level: 2 })).toBeVisible()

  // The ⋯ menu: keyboard works, Escape closes it and focus goes back.
  await page.getByRole('button', { name: `More for ${made.name}` }).click()
  const menu = page.getByRole('menu', { name: `More for ${made.name}` })
  await expect(menu.getByRole('menuitem', { name: 'Mods' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(menu.getByRole('menuitem', { name: 'Logs' })).toBeFocused()
  await shot('16a-library-menu')
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(page.getByRole('button', { name: `More for ${made.name}` })).toBeFocused()

  // Right-click on a row opens the same menu, at the cursor.
  await row(made.name).click({ button: 'right' })
  await expect(menu.getByRole('menuitem', { name: 'Change version' })).toBeVisible()
  await page.mouse.click(5, 300) // a click outside closes it
  await expect(menu).toHaveCount(0)

  // Rename.
  await more(made.name, 'Rename')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('textbox', { name: 'Name' })).toBeFocused()
  await dialog.getByRole('textbox', { name: 'Name' }).fill('E2E Test Install')
  await shot('16b-library-rename')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('heading', { name: 'E2E Test Install', level: 2 })).toBeVisible()
  await expect(page.getByRole('button', { name: 'More for E2E Test Install' })).toBeFocused() // focus comes back

  // Escape closes a dialog without changing anything.
  await more('E2E Test Install', 'Rename')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // Change version.
  await more('E2E Test Install', 'Change version')
  await page.getByRole('dialog').getByRole('radio', { name: '1.20.4', exact: true }).click()
  await shot('16c-library-change-version')
  await page.getByRole('dialog').getByRole('button', { name: 'Change to 1.20.4' }).click()
  await expect(page.getByText('Minecraft 1.20.4', { exact: true })).toBeVisible()

  // Logs: none yet.
  await more('E2E Test Install', 'Logs')
  await expect(page.getByRole('dialog', { name: 'Log: E2E Test Install' })).toContainText('no log yet')
  await shot('16d-library-logs')
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click()

  // Duplicate: a new install, selected.
  await more('E2E Test Install', 'Duplicate')
  await expect(page.getByRole('heading', { name: 'E2E Test Install copy', level: 2 })).toBeVisible()
  const copy = await page.evaluate(() => window.kairo.installs.list().then((l) => l.find((i) => i.name === 'E2E Test Install copy')!))
  expect(copy.mc).toBe('1.20.4')
  expect(copy.id).not.toBe(made.id)

  // Appearance: an accent and corners of its own, shown while choosing, saved with the install.
  const cssVar = (name: string) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name)
  await page.getByRole('button', { name: 'Home' }).click()
  await page.getByRole('button', { name: /Choose what to play/ }).click()
  await page.getByRole('radio', { name: /^E2E Test Install copy, Minecraft/ }).click()
  await page.getByRole('button', { name: 'Library' }).click()
  await more('E2E Test Install copy', 'Appearance')
  const look = page.getByRole('dialog', { name: 'Look for E2E Test Install copy' })
  await look.getByRole('radio', { name: 'Mint' }).click()
  await look.getByRole('radio', { name: 'Sharp' }).click()
  await expect.poll(() => cssVar('--r-card'), { timeout: 3000 }).toBe('6px')
  await expect.poll(() => cssVar('--accent'), { timeout: 3000 }).toBe('rgb(110, 231, 183)')
  await shot('16f-library-appearance')
  // Cancel puts the saved look back.
  await look.getByRole('button', { name: 'Cancel' }).click()
  await expect.poll(() => cssVar('--r-card'), { timeout: 3000 }).toBe('18px')
  await more('E2E Test Install copy', 'Appearance')
  await look.getByRole('radio', { name: 'Gold' }).click()
  await look.getByRole('radio', { name: 'Soft' }).click()
  await look.getByRole('button', { name: 'Save' }).click()
  await expect(look).toHaveCount(0)
  expect(await page.evaluate(() => window.kairo.installs.list().then((l) => l.find((i) => i.name === 'E2E Test Install copy')!.look))).toEqual({
    accent: '#ffd166',
    rounding: 'soft'
  })
  await expect.poll(() => cssVar('--r-card'), { timeout: 3000 }).toBe('12px')
  await shot('16g-library-own-look')
  // Both backgrounds follow it: Aurora's glow is the accent, and so is the Pixel field's trail.
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.bd-blob-a')!).backgroundColor)).toBe('rgb(255, 209, 102)')
  // Its own picture: shown behind the launcher while it's selected.
  const picDir = mkdtempSync(join(tmpdir(), 'kairo-install-picture-'))
  const pic = join(picDir, 'install.png')
  writeFileSync(pic, stripesPng(320, 180))
  await app.evaluate(({ dialog }, picked) => {
    ;(dialog as unknown as { showOpenDialog: () => Promise<unknown> }).showOpenDialog = async () => ({ canceled: false, filePaths: [picked] })
  }, pic)
  await more('E2E Test Install copy', 'Appearance')
  await look.getByRole('button', { name: 'Choose picture…' }).click()
  await expect(look.getByRole('img', { name: 'Picture for E2E Test Install copy' })).toBeVisible()
  await expect(page.locator('.bd-custom')).toHaveAttribute('data-on', 'true')
  await shot('16h-library-appearance-picture')
  await look.getByRole('button', { name: 'Save' }).click()
  await expect(page.locator('.bd-custom')).toHaveAttribute('data-on', 'true')
  const shown = await page.locator('.bd-custom .bd-picture').evaluateAll((els) =>
    els.filter((e) => getComputedStyle(e).opacity === '1').map((e) => getComputedStyle(e).backgroundImage)
  )
  expect(shown.join(' ')).toContain(`kairo-bg://install/${copy.id}`)
  await shot('16i-library-own-picture')
  rmSync(picDir, { recursive: true, force: true })

  // A look that isn't one is refused.
  expect(
    await page.evaluate((id) => window.kairo.installs.setLook(id, { accent: 'red; x', rounding: 'soft' }).then(() => 'ok', () => 'rejected'), copy.id)
  ).toBe('rejected')
  problems.length = 0

  // Delete both.
  for (const name of ['E2E Test Install copy', 'E2E Test Install']) {
    await row(name).click()
    await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible()
    await more(name, 'Delete')
    await expect(page.getByRole('dialog', { name: `Delete ${name}?` })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Keep it' })).toBeFocused()
    if (name === 'E2E Test Install') await shot('16e-library-delete')
    await page.getByRole('button', { name: 'Move to Recycle Bin' }).click()
    await expect(row(name)).toHaveCount(0)
  }
  // Deleting an install deletes its picture too.
  expect(await page.evaluate(() => window.kairo.background.files().then((f) => Object.keys(f.installs)))).toEqual([])
  const trashed = await app.evaluate(() => (globalThis as unknown as { trashed: string[] }).trashed)
  expect(trashed).toHaveLength(2)
  for (const path of trashed) expect(path).toMatch(/[\\/]installs[\\/]/)
  const after = await page.evaluate(() => window.kairo.installs.list().then((l) => l.map((i) => i.id)))
  expect(after.sort()).toEqual([...before].sort())

  // Malformed ids are refused by the main process.
  expect(await page.evaluate(() => window.kairo.installs.remove('../../x').then(() => 'ok', () => 'rejected'))).toBe('rejected')
  expect(await page.evaluate(() => window.kairo.game.logs('../x').then(() => 'ok', () => 'rejected'))).toBe('rejected')
  problems.length = 0 // the rejected calls log IPC errors on purpose
})

test('mods: find on Modrinth, install, turn off, remove', async () => {
  await app.evaluate(({ shell }) => {
    ;(shell as { trashItem: (p: string) => Promise<void> }).trashItem = async (p: string) =>
      process.getBuiltinModule('node:fs').rmSync(p, { recursive: true, force: true })
  })
  const before = await page.evaluate(() => window.kairo.installs.list().then((l) => l.map((i) => i.id)))
  await newInstall(/^Fabric/, '1.20.1')
  const made = await page.evaluate((ids) => window.kairo.installs.list().then((l) => l.find((i) => !ids.includes(i.id))!), before)

  await page.getByRole('button', { name: 'Library' }).click()
  await page.locator('.librow').filter({ has: page.locator('.librow-name').getByText(made.name, { exact: true }) }).click()
  await more(made.name, 'Mods')
  const dialog = page.getByRole('dialog', { name: `Mods: ${made.name}` })
  await expect(dialog.getByText(/No mods yet/)).toBeVisible()

  // Search shows only mods for this loader and version; icons come through kairo-icon://.
  await dialog.getByRole('tab', { name: 'Find mods' }).click()
  // Sorting asks Modrinth again in that order.
  await dialog.getByRole('button', { name: /^Sort: / }).click()
  await page.getByRole('menuitemradio', { name: 'Newest' }).click()
  await expect(dialog.getByRole('button', { name: 'Sort: Newest' })).toBeVisible()
  // Escape closes only the menu, not the Mods dialog behind it.
  await dialog.getByRole('button', { name: /^Sort: / }).click()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu', { name: 'Sort mods' })).toHaveCount(0)
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.mod-hit').first()).toBeVisible({ timeout: 20_000 })
  await dialog.getByRole('button', { name: /^Sort: / }).click()
  await page.getByRole('menuitemradio', { name: 'Best match' }).click()

  // Pick two (from two searches), then install them together.
  await dialog.getByRole('searchbox', { name: 'Search mods' }).fill('mod menu')
  const pickMenu = dialog.getByRole('button', { name: 'Pick Mod Menu', exact: true })
  await expect(pickMenu).toBeVisible({ timeout: 20_000 })
  await pickMenu.click()
  await expect(dialog.getByText(/^Gets /)).toBeVisible({ timeout: 20_000 })
  await dialog.getByRole('searchbox', { name: 'Search mods' }).fill('lithium')
  const pickLithium = dialog.getByRole('button', { name: 'Pick Lithium', exact: true })
  await expect(pickLithium).toBeVisible({ timeout: 20_000 })
  await pickLithium.click()
  const installTwo = dialog.getByRole('button', { name: 'Install 2 mods' })
  await expect(installTwo).toBeEnabled({ timeout: 20_000 })
  await shot('16f-mods-find')
  await installTwo.click()
  await expect(dialog.getByRole('button', { name: 'Lithium is installed', exact: true })).toBeVisible({ timeout: 90_000 })
  await dialog.getByRole('searchbox', { name: 'Search mods' }).fill('mod menu')
  await expect(dialog.getByRole('button', { name: 'Mod Menu is installed', exact: true })).toBeVisible({ timeout: 20_000 })

  // Modrinth's search matches loader and version separately; the check doesn't let a mod through
  // that has no file for exactly this loader and version (Create: Forge and NeoForge only).
  expect(await page.evaluate((id) => window.kairo.mods.check(id, 'LNytGWDc'), made.id)).toEqual({ ok: false, message: 'No Fabric 1.20.1 version' })

  await dialog.getByRole('tab', { name: /^Installed/ }).click()
  await expect(dialog.locator('.mod-item').filter({ hasText: 'Mod Menu' })).toBeVisible()
  await dialog.getByRole('switch', { name: 'Mod Menu on', exact: true }).click()
  await expect(dialog.getByRole('switch', { name: 'Mod Menu on', exact: true })).toHaveAttribute('aria-checked', 'false')
  const files = await app.evaluate(({ app }, name) => {
    const fs = process.getBuiltinModule('node:fs')
    const path = process.getBuiltinModule('node:path')
    return fs.readdirSync(path.join(app.getPath('userData'), 'installs', name, 'mods'))
  }, made.name)
  // Turned off = renamed. Anything the builder had ticked (Sodium, Iris) came along on this first install.
  expect(files).toContainEqual(expect.stringMatching(/^modmenu.*\.jar\.disabled$/))
  expect(files.filter((f) => f.startsWith('modmenu'))).toHaveLength(1)
  expect(files).toContainEqual(expect.stringMatching(/^lithium.*\.jar$/))
  await shot('16g-mods-installed')

  await dialog.getByRole('button', { name: 'Remove Mod Menu', exact: true }).click()
  await expect(dialog.getByRole('switch', { name: 'Mod Menu on', exact: true })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Done' }).click()

  // Malformed calls are refused by the main process.
  expect(await page.evaluate((id) => window.kairo.mods.remove(id, '../../x.jar').then((r) => r.ok), made.id)).toBe(false)
  expect(await page.evaluate(() => window.kairo.mods.install('../x', ['AANobbMI']).then(() => 'ok', () => 'rejected'))).toBe('rejected')
  expect(await page.evaluate((id) => window.kairo.mods.install(id, ['../../x']).then(() => 'ok', () => 'rejected'), made.id)).toBe('rejected')
  expect(await page.evaluate((id) => window.kairo.mods.install(id, []).then(() => 'ok', () => 'rejected'), made.id)).toBe('rejected')
  problems.length = 0 // the rejected call logs an IPC error on purpose

  expect(await page.evaluate((id) => window.kairo.installs.remove(id).then((r) => r.ok), made.id)).toBe(true)
})

test('settings: every tab', async () => {
  await page.getByRole('button', { name: 'Settings' }).click()
  for (const [i, name] of ['Game', 'Launcher', 'Account', 'Privacy', 'About'].entries()) {
    await page.getByRole('tab', { name }).click()
    await expect(page.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true')
    await shot(`${17 + i}-settings-${name.toLowerCase()}`)
  }
  await page.getByRole('tab', { name: 'Account' }).click()
  await page.getByRole('button', { name: 'Add another account' }).click()
  await expect(page.getByRole('heading', { name: 'Add an account' })).toBeVisible()
  await shot('17b-add-account')
  await page.getByRole('button', { name: 'Back to Settings' }).click()
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible()
  expect(await page.evaluate(() => window.kairo.auth.switchTo('../../x').then(() => 'ok', () => 'rejected'))).toBe('rejected')
  problems.length = 0 // the rejected call logs an IPC error on purpose

  // Home layouts: each one moves the title and Play button.
  for (const [name, id] of [
    ['Centred', 'centre'],
    ['Side panel', 'panel'],
    ['Bottom bar', 'compact'],
    ['Classic', 'classic']
  ] as const) {
    await page.getByRole('tab', { name: 'Launcher' }).click()
    await page.getByRole('radio', { name, exact: true }).click()
    await expect.poll(() => page.evaluate(() => window.kairo.settings.get().then((s) => s.homeLayout))).toBe(id)
    await page.getByRole('button', { name: 'Home' }).click()
    await expect(page.locator('.screen-home')).toHaveAttribute('data-layout', id)
    await expect(page.getByRole('button', { name: /^Play / })).toBeInViewport()
    if (id !== 'classic') await shot(`17c-home-layout-${id}`)
    await page.getByRole('button', { name: 'Settings' }).click()
  }

  await page.getByRole('tab', { name: 'Game' }).click()
  await page.getByRole('switch', { name: 'Use my own Java' }).click()
  await shot('22-settings-game-java')

  // Browse… opens a file dialog; cancelling it keeps the path.
  await app.evaluate(({ dialog }) => {
    ;(dialog as unknown as { showOpenDialog: () => Promise<unknown> }).showOpenDialog = async () => ({ canceled: true, filePaths: [] })
  })
  await page.getByRole('button', { name: 'Browse…' }).click()
  await expect(page.getByRole('textbox', { name: 'Path to Java' })).toHaveValue('')
  await page.getByRole('switch', { name: 'Use my own Java' }).click()

  // Changes are saved by the main process, and checked on the way in.
  await page.getByRole('tab', { name: 'Launcher' }).click()
  await page.getByRole('switch', { name: 'Update the launcher automatically' }).click()
  await expect.poll(() => page.evaluate(() => window.kairo.settings.get().then((s) => s.autoUpdate))).toBe(false)
  await page.getByRole('switch', { name: 'Update the launcher automatically' }).click()
  await expect.poll(() => page.evaluate(() => window.kairo.settings.get().then((s) => s.autoUpdate))).toBe(true)
  const cleaned = await page.evaluate(() =>
    window.kairo.settings.get().then((s) => window.kairo.settings.set({ ...s, memoryGB: 9999, javaPath: 42 as unknown as string }))
  )
  expect(cleaned.memoryGB).toBe(4)
  expect(cleaned.javaPath).toBe('')
})

/** A real, decodable PNG (stripes), for the custom background. */
function stripesPng(w: number, h: number): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = y * (w * 3 + 1) + 1 + x * 3
      const on = ((x + y) >> 4) % 2 === 0
      raw[o] = on ? 200 : 30
      raw[o + 1] = 90
      raw[o + 2] = on ? 120 : 220
    }
  }
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (buf: Buffer) => {
    let c = 0xffffffff
    for (const b of buf) c = table[(c ^ b) & 0xff]! ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const sum = Buffer.alloc(4)
    sum.writeUInt32BE(crc(body))
    return Buffer.concat([len, body, sum])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

// The classic 1x1 GIF.
const ONE_PIXEL_GIF = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64')

test('accounts: skin heads, the account menu, pictures, and sign out asks first', async () => {
  const STEVE = '31f477eb1a7beee631c2ca64d06f8f68fa93a3386d04452ab27f43acdf1b60cb'
  const uuid = 'f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0'
  const name = 'Kairo Tester' // has a space, so it can't be anyone's real player name
  const writeAccounts = (list: unknown[]) =>
    app.evaluate(({ app }, list) => {
      const fs = process.getBuiltinModule('node:fs')
      const path = process.getBuiltinModule('node:path')
      fs.writeFileSync(path.join(app.getPath('userData'), 'accounts.json'), JSON.stringify({ schema: 1, active: null, accounts: list }))
    }, list)
  const restart = async () => {
    await page.reload()
    await page.getByRole('button', { name: 'Continue with the offline dev account' }).click()
    await expect(page.getByRole('status')).toContainText('Offline dev account')
  }
  await writeAccounts([{ uuid, name, homeAccountId: 'kairo-e2e-stand-in', addedAt: 0, skin: STEVE }])
  await restart()

  // The skin comes through kairo-bg://skin/<uuid>, checked to be a 64 × 64 skin.
  const size = await page.evaluate(
    (u) =>
      new Promise<string>((resolve) => {
        const img = new Image()
        img.onload = () => resolve(`${img.naturalWidth}x${img.naturalHeight}`)
        img.onerror = () => resolve('refused')
        img.src = `kairo-bg://skin/${u}?v=1`
      }),
    uuid
  )
  expect(size).toBe('64x64')

  // The small menu from the rail: switch, add, manage.
  await page.getByRole('button', { name: /^Account: / }).click()
  const menu = page.getByRole('menu', { name: 'Accounts' })
  await expect(menu.getByRole('menuitemradio', { name: new RegExp(name) })).toBeVisible()
  await expect(menu.locator('.avatar[data-kind="head"] canvas')).toHaveCount(1)
  await shot('17d-account-menu')
  await menu.getByRole('menuitem', { name: 'Manage accounts' }).click()
  await expect(page.getByRole('tab', { name: 'Account' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('.account-card .avatar[data-kind="head"]')).toHaveCount(1)
  await shot('17e-settings-accounts')

  // Sign out asks first, and Cancel is the safe default.
  await page.getByRole('button', { name: `More for ${name}` }).click()
  await page.getByRole('menuitem', { name: 'Sign out…' }).click()
  const ask = page.getByRole('dialog', { name: `Sign out of ${name}?` })
  await expect(ask).toBeVisible()
  await expect(ask.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await shot('17f-sign-out-asks')
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(ask).toHaveCount(0)
  expect((await page.evaluate(() => window.kairo.auth.state())).accounts.map((a) => a.name)).toEqual([name])

  // A picture of your own instead of the head, and back.
  const dir = mkdtempSync(join(tmpdir(), 'kairo-account-picture-'))
  const pic = join(dir, 'me.png')
  writeFileSync(pic, stripesPng(96, 96))
  await app.evaluate(({ dialog }, picked) => {
    ;(dialog as unknown as { showOpenDialog: () => Promise<unknown> }).showOpenDialog = async () => ({ canceled: false, filePaths: [picked] })
  }, pic)
  await page.getByRole('button', { name: `More for ${name}` }).click()
  await page.getByRole('menuitem', { name: 'Choose a picture…' }).click()
  await expect(page.locator('.account-card .avatar[data-kind="picture"]')).toHaveCount(1)
  await page.getByRole('button', { name: `More for ${name}` }).click()
  await page.getByRole('menuitem', { name: 'Use my skin' }).click()
  await expect(page.locator('.account-card .avatar[data-kind="head"]')).toHaveCount(1)
  expect(await page.evaluate(() => window.kairo.background.files().then((f) => Object.keys(f.accounts)))).toEqual([])
  rmSync(dir, { recursive: true, force: true })

  // Odd slots and skin addresses are refused.
  expect(await page.evaluate(() => window.kairo.background.remove('account:../../x' as never).then(() => 'ok', () => 'rejected'))).toBe('rejected')
  const odd = await page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const img = new Image()
        img.onload = () => resolve('loaded')
        img.onerror = () => resolve('refused')
        img.src = 'kairo-bg://skin/..%2F..%2Fsettings.json'
      })
  )
  expect(odd).toBe('refused')
  problems.length = 0 // the refused picture logs a 404 on purpose

  await writeAccounts([])
  await restart()
})

test('addons: only with Kairo, install, where they are used, update, uninstall', async () => {
  // A local release folder stands in for Mordsome/KairoAddons (test builds only).
  const dir = mkdtempSync(join(tmpdir(), 'kairo-addons-release-'))
  const publish = (files: Record<string, Buffer>) => {
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    for (const [name, bytes] of Object.entries(files)) writeFileSync(join(dir, name), bytes)
  }
  await app.evaluate((_, d) => {
    process.env['KAIRO_TEST_ADDONS_DIR'] = d
  }, dir)

  // Kairo is selected: the Addons button is on the rail. Nothing published yet: said calmly.
  await page.getByRole('button', { name: 'Home', exact: true }).click()
  await page.getByRole('button', { name: /Choose what to play/ }).click()
  await page.getByRole('radio', { name: /^Kairo, Minecraft/ }).click()
  await page.getByRole('button', { name: 'Addons', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Addons', level: 1 })).toBeVisible()
  await expect(page.getByText('No addons yet')).toBeVisible()
  await shot('30-addons-empty')

  publish(
    addonRelease([
      { id: 'plastic-menus', name: 'Plastic Menus', icon: true, preview: true, group: 'themes' },
      { id: 'void-trails', name: 'Void Trails', editions: ['void'], group: 'effects' },
      { id: 'animations', name: 'Animations', editions: ['kairo'], group: 'effects' },
      { id: 'retro', name: 'Retro', group: 'themes', conflicts: ['plastic-menus'] },
      { id: 'mystery', name: 'Mystery', group: 'seasonal' }
    ])
  )
  await page.getByRole('button', { name: 'Check for updates' }).click()
  // Under a heading per group, in order; an unknown group is "Other"; empty groups have no heading.
  await expect(page.locator('.addon-group-head')).toHaveText([/^Themes/, /^Effects/, /^Other/])
  const plastic = page.locator('.addonrow').filter({ hasText: 'Plastic Menus' })
  await expect(plastic).toContainText('Not installed')
  await expect(plastic.locator('img.addon-icon')).toBeVisible()
  await expect(plastic.locator('.addon-edition')).toHaveText(['Kairo', 'Kairo Void'])
  await shot('31-addons-list')

  // Install: on for both editions; a switch for each edition it's made for, and its preview picture.
  await plastic.click()
  await expect(page.locator('.addon-preview img')).toBeVisible()
  await page.getByRole('button', { name: 'Install', exact: true }).click()
  await expect(plastic).toContainText('Installed')
  const switches = page.locator('.addon-switches').getByRole('switch')
  await expect(switches).toHaveCount(2)
  const inKairo = page.getByRole('switch', { name: 'Plastic Menus in Kairo', exact: true })
  const inVoid = page.getByRole('switch', { name: 'Plastic Menus in Kairo Void' })
  await expect(inKairo).toHaveAttribute('aria-checked', 'true')
  await expect(inVoid).toHaveAttribute('aria-checked', 'true')
  await inKairo.click()
  await expect(inKairo).toHaveAttribute('aria-checked', 'false')
  await shot('32-addons-installed')
  const choice = () => page.evaluate(() => window.kairo.addons.state().then((s) => s.addons.find((a) => a.id === 'plastic-menus')?.choice))
  // The saved choice keeps its old form.
  await expect.poll(choice).toBe('void')

  // A Kairo Void-only addon has only the Kairo Void switch.
  await page.locator('.addonrow').filter({ hasText: 'Void Trails' }).click()
  await expect(page.locator('.addon-preview-empty')).toBeVisible()
  await page.getByRole('button', { name: 'Install', exact: true }).click()
  await expect(page.locator('.addon-switches').getByRole('switch')).toHaveCount(1)
  await expect(page.getByRole('switch', { name: 'Void Trails in Kairo Void' })).toBeVisible()
  expect(await page.evaluate(() => window.kairo.addons.setChoice('void-trails', 'kairo').then((r) => r.ok))).toBe(false)

  // Animations: a Kairo switch, and "Built into Kairo Void".
  await page.locator('.addonrow').filter({ hasText: 'Animations' }).click()
  await page.getByRole('button', { name: 'Install', exact: true }).click()
  await expect(page.locator('.addon-switches').getByRole('switch')).toHaveCount(1)
  await expect(page.locator('.addon-switches')).toContainText('Built into Kairo Void')
  await shot('32b-addons-built-in')

  // Two addons that don't go together: installing the second asks which one to keep.
  const retro = page.locator('.addonrow').filter({ hasText: 'Retro' })
  await retro.click()
  await expect(page.getByText("Doesn't go together with Plastic Menus")).toBeVisible()
  await page.getByRole('button', { name: 'Install', exact: true }).click()
  const ask = page.getByRole('dialog', { name: "Retro and Plastic Menus don't go together" })
  await expect(ask).toBeVisible()
  await shot('33-addons-clash')
  await ask.getByRole('button', { name: 'Keep Retro' }).click()
  await expect(ask).toHaveCount(0)
  const allChoices = () => page.evaluate(() => window.kairo.addons.state().then((s) => Object.fromEntries(s.addons.map((a) => [a.id, a.choice]))))
  // Plastic Menus was on for Kairo Void only, where they met: it's off there now, and Retro is on for both.
  await expect.poll(allChoices).toMatchObject({ retro: 'both', 'plastic-menus': 'off' })
  await page.getByRole('button', { name: 'Uninstall Retro' }).click()
  await expect(retro).toContainText('Not installed')
  await plastic.click()
  await page.getByRole('switch', { name: 'Plastic Menus in Kairo Void' }).click()
  await expect.poll(choice).toBe('void')

  // A newer version in the catalogue: Update.
  publish(
    addonRelease([
      { id: 'plastic-menus', name: 'Plastic Menus', icon: true, version: '1.1.0', group: 'themes' },
      { id: 'void-trails', name: 'Void Trails', editions: ['void'], group: 'effects' },
      { id: 'animations', name: 'Animations', editions: ['kairo'], group: 'effects' }
    ])
  )
  await page.getByRole('button', { name: 'Check for updates' }).click()
  await expect(plastic).toContainText('Update available')
  await plastic.click()
  await page.getByRole('button', { name: 'Update to 1.1.0' }).click()
  await expect(plastic).toContainText('Installed')
  await expect(plastic.locator('.mc-chip')).toHaveText('1.1.0')
  expect(await choice()).toBe('void')

  // Uninstall: gone from disk, back to Not installed.
  for (const name of ['Plastic Menus', 'Void Trails', 'Animations']) {
    await page.locator('.addonrow').filter({ hasText: name }).click()
    await page.getByRole('button', { name: `Uninstall ${name}` }).click()
    await expect(page.locator('.addonrow').filter({ hasText: name })).toContainText('Not installed')
  }
  const left = await app.evaluate(({ app }) => {
    const fs = process.getBuiltinModule('node:fs')
    const path = process.getBuiltinModule('node:path')
    const d = path.join(app.getPath('userData'), 'addons')
    return fs.existsSync(d) ? fs.readdirSync(d) : []
  })
  expect(left).toEqual([])

  // Malformed calls are refused by the main process.
  expect(await page.evaluate(() => window.kairo.addons.install('../../x').then(() => 'ok', () => 'rejected'))).toBe('rejected')
  expect(await page.evaluate(() => window.kairo.addons.setChoice('plastic-menus', 'all' as never).then(() => 'ok', () => 'rejected'))).toBe('rejected')
  problems.length = 0 // the rejected calls log IPC errors on purpose

  // Not Kairo: no Addons button, and its page closes.
  const before = await page.evaluate(() => window.kairo.installs.list().then((l) => l.map((i) => i.id)))
  await newInstall(/^Fabric/, '1.20.1')
  const fabric = await page.evaluate((ids) => window.kairo.installs.list().then((l) => l.find((i) => !ids.includes(i.id))!), before)
  await page.getByRole('button', { name: 'Home', exact: true }).click()
  await page.getByRole('button', { name: /Choose what to play/ }).click()
  await page.getByRole('radio', { name: new RegExp(`^${fabric.name}, Minecraft`) }).click()
  await expect(page.getByRole('button', { name: 'Addons', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: /Choose what to play/ }).click()
  await page.getByRole('radio', { name: /^Kairo Void, Minecraft/ }).click()
  await expect(page.getByRole('button', { name: 'Addons', exact: true })).toBeVisible()
  await page.getByRole('button', { name: /Choose what to play/ }).click()
  await page.getByRole('radio', { name: /^Kairo, Minecraft/ }).click()
  expect(await page.evaluate((id) => window.kairo.installs.remove(id).then((r) => r.ok), fabric.id)).toBe(true)

  await app.evaluate(() => {
    delete process.env['KAIRO_TEST_ADDONS_DIR']
  })
  rmSync(dir, { recursive: true, force: true })
})

test('backgrounds: Pixel field, Aurora and your own picture', async () => {
  const pictures = () =>
    app.evaluate(({ app }) => {
      const fs = process.getBuiltinModule('node:fs')
      const path = process.getBuiltinModule('node:path')
      const dir = path.join(app.getPath('userData'), 'backgrounds')
      return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f !== 'backgrounds.json') : []
    })
  const nextPick = (f: string) =>
    app.evaluate(({ dialog }, picked) => {
      ;(dialog as unknown as { showOpenDialog: () => Promise<unknown> }).showOpenDialog = async () => ({ canceled: false, filePaths: [picked] })
    }, f)
  const kind = () => page.evaluate(() => window.kairo.settings.get().then((s) => s.background.kind))

  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('tab', { name: 'Launcher' }).click()
  await expect(page.getByRole('radio', { name: /Pixel field/ })).toHaveAttribute('aria-checked', 'true')
  await expect(page.locator('.bd-pixels')).toHaveAttribute('data-on', 'true')

  await page.getByRole('radio', { name: /Aurora/ }).click()
  await expect(page.locator('.bd-aurora')).toHaveAttribute('data-on', 'true')
  await expect.poll(kind).toBe('aurora')
  await shot('26-settings-background-aurora')

  // A program renamed to .png is refused by its content.
  const dir = mkdtempSync(join(tmpdir(), 'kairo-pictures-'))
  const fake = join(dir, 'photo.png')
  writeFileSync(fake, 'MZ this is a program, not a picture')
  await nextPick(fake)
  await page.getByRole('radio', { name: /Custom/ }).click()
  await expect(page.getByRole('alert')).toContainText("isn't a picture the launcher can use")
  expect(await kind()).toBe('aurora')
  expect(await pictures()).toEqual([])

  // A real picture from the file dialog.
  const real = join(dir, 'my background.png')
  writeFileSync(real, stripesPng(640, 360))
  await nextPick(real)
  await page.getByRole('radio', { name: /Custom/ }).click()
  await expect(page.locator('.bd-custom')).toHaveAttribute('data-on', 'true')
  await expect.poll(kind).toBe('custom')
  expect(await page.locator('.bd-custom .bd-picture').first().evaluate((e) => getComputedStyle(e).backgroundImage)).toContain('kairo-bg://current')
  const first = await pictures()
  expect(first).toHaveLength(1)
  await shot('27-settings-background-custom')

  // Dropping a picture on the card replaces it; the old file is deleted.
  const transfer = await page.evaluateHandle((bytes) => {
    const dt = new DataTransfer()
    dt.items.add(new File([new Uint8Array(bytes)], 'dropped.gif', { type: 'image/gif' }))
    return dt
  }, Array.from(ONE_PIXEL_GIF))
  await page.locator('.bg-card').dispatchEvent('drop', { dataTransfer: transfer })
  await expect.poll(async () => (await pictures())[0]).toMatch(/\.gif$/)
  expect(await pictures()).toHaveLength(1)

  // The page can only reach the two stored pictures through kairo-bg://.
  const other = await page.evaluate(() =>
    new Promise<string>((resolve) => {
      const img = new Image()
      img.onload = () => resolve('loaded')
      img.onerror = () => resolve('refused')
      img.src = 'kairo-bg://elsewhere/?x=1'
    })
  )
  expect(other).toBe('refused')
  problems.length = 0 // the refused picture logs a 404 on purpose

  // Reduce motion: the picture is drawn once, still.
  await page.getByRole('switch', { name: 'Reduce motion' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-reduce-motion', 'true')
  await expect(page.locator('.bd-custom canvas.bd-still')).toHaveCount(1)
  await page.getByRole('switch', { name: 'Reduce motion' }).click()

  // Remove: back to the Pixel field, nothing left on disk.
  await page.getByRole('button', { name: 'Remove image' }).click()
  await expect.poll(kind).toBe('pixels')
  await expect(page.locator('.bd-pixels')).toHaveAttribute('data-on', 'true')
  expect(await pictures()).toEqual([])
  rmSync(dir, { recursive: true, force: true })
})

test('Void theme follows the selected install', async () => {
  await page.getByRole('button', { name: 'Home' }).click()
  await page.getByRole('button', { name: /Choose what to play/ }).click()
  await page.getByRole('radio', { name: /^Kairo Void, Minecraft/ }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'void')
  await shot('23-home-void')
  await page.getByRole('button', { name: 'Library' }).click()
  await page.getByRole('button', { name: /^Kairo Void 26\.4/ }).click()
  await shot('24-library-void')
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('tab', { name: 'Launcher' }).click()
  await shot('25-settings-void')

  // Turning "Match the selected install" off goes back to Kairo colours.
  await page.getByRole('switch', { name: 'Match the selected install' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'kairo')
})

test('keyboard focus is visible', async () => {
  await page.getByRole('button', { name: 'Home' }).click()
  await page.getByRole('button', { name: 'Library' }).focus()
  await page.keyboard.press('Tab')
  const outline = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement
    const s = getComputedStyle(el)
    return { style: s.outlineStyle, width: s.outlineWidth }
  })
  expect(outline).toEqual({ style: 'solid', width: '2px' })
})

test('reduced motion turns off slides and zooms', async () => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true)
  await page.waitForTimeout(1600) // the switch itself still animates once
  const transforms = await page.evaluate(() => ({
    picker: getComputedStyle(document.querySelector('.screen-pick')!).transform,
    background: getComputedStyle(document.querySelector('.bd-blob')!).animationName,
    still: document.querySelector('.backdrop')!.getAttribute('data-still')
  }))
  expect(transforms).toEqual({ picker: 'none', background: 'none', still: 'true' })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
})

test('no console errors or CSP violations', () => {
  expect(problems).toEqual([])
})
