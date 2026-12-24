import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

// What the launch tests that make their own installs share: the launcher on the launch tests' own data folder, and
// playing an install until Minecraft has drawn something.

const LAUNCH_DATA = resolve('test-results', 'launch-data')
const FAKE_MC = resolve('test-results', 'fake-minecraft', '.minecraft')

export interface Launcher {
  app: ElectronApplication
  page: Page
  userData: string
  /** Installs made by this test; deleted by close(). */
  made: { id: string; name: string }[]
}

/** The dev account, when the launcher asks who's playing (every time its page loads). */
async function signIn(page: Page): Promise<void> {
  const offline = page.getByRole('button', { name: 'Continue with the offline dev account' })
  await offline.waitFor({ timeout: 5000 }).then(
    () => offline.click(),
    () => undefined
  )
}

/** Loads the launcher's page again, so it shows installs that were made behind its back. */
export async function refresh({ page }: Launcher): Promise<void> {
  await page.reload()
  await signIn(page)
}

/** Starts the launcher and removes installs whose name starts with `prefix`, left over from a run that stopped half-way. */
export async function open(prefix: string): Promise<Launcher> {
  mkdirSync(FAKE_MC, { recursive: true })
  const env = Object.fromEntries(
    Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined && e[0] !== 'ELECTRON_RENDERER_URL')
  )
  const app = await electron.launch({ args: ['.', `--user-data-dir=${LAUNCH_DATA}`], env: { ...env, KAIRO_DEV_ACCOUNT: 'offline', KAIRO_DEV_MINECRAFT_DIR: FAKE_MC } })
  const page = await app.firstWindow()
  const userData = await app.evaluate(({ app }) => app.getPath('userData'))
  // Deleting the test installs removes them for good (they're only test data).
  await app.evaluate(({ shell }) => {
    ;(shell as { trashItem: (p: string) => Promise<void> }).trashItem = async (p: string) =>
      process.getBuiltinModule('node:fs').rmSync(p, { recursive: true, force: true })
  })
  for (const old of await page.evaluate(() => window.kairo.installs.list())) {
    if (old.name.startsWith(prefix)) await page.evaluate((id) => window.kairo.installs.remove(id), old.id)
  }
  await signIn(page)
  return { app, page, userData, made: [] }
}

export async function close(l: Launcher | undefined): Promise<void> {
  if (!l) return
  const { page } = l
  await page.evaluate(() => window.kairo.game.stop()).catch(() => undefined)
  await expect
    .poll(() => page.evaluate(() => window.kairo.game.state().then((s) => s.phase)), { timeout: 60_000 })
    .toBe('idle')
    .catch(() => undefined)
  for (const m of l.made) await page.evaluate((id) => window.kairo.installs.remove(id), m.id).catch(() => undefined)
  await l.app.close()
}

/** Plays an install until Minecraft has drawn its title screen, and returns its log. */
export async function play({ page, userData }: Launcher, name: string): Promise<string> {
  const log = join(userData, 'installs', name, 'logs', 'latest.log')
  if (existsSync(log)) rmSync(log)
  await expect(async () => {
    await page.getByRole('button', { name: 'Home', exact: true }).click()
    await page.getByRole('button', { name: /Choose what to play/ }).click({ timeout: 5000 })
    await page.getByRole('radio', { name: new RegExp(`^${name}, Minecraft`) }).click({ timeout: 5000 })
  }).toPass({ timeout: 60_000 })
  await page.getByRole('button', { name: new RegExp(`^Play ${name}`) }).click()
  const warning = page.getByRole('alertdialog', { name: 'Kairo Void has flashing lights.' })
  if (await warning.waitFor({ timeout: 1500 }).then(() => true, () => false)) {
    await warning.getByRole('button', { name: 'I understand, install' }).click()
  }
  await expect
    .poll(
      async () => {
        const state = await page.evaluate(() => window.kairo.game.state())
        if (state.error) throw new Error(`${state.error.title}: ${state.error.message}`)
        if (state.crash) throw new Error(`The game crashed: ${state.crash.message}`)
        return state.phase
      },
      { timeout: 30 * 60_000, intervals: [1000] }
    )
    .toBe('running')
  await expect
    .poll(() => (existsSync(log) ? readFileSync(log, 'utf8') : ''), { timeout: 4 * 60_000, intervals: [1000] })
    .toMatch(/Render pipelines compiled[\s\S]*(Sound engine started|Created: \d+x\d+)|(Sound engine started|Created: \d+x\d+)[\s\S]*Render pipelines compiled/)
  // A few seconds on the first screen: a broken drawing hook would crash it here.
  await page.waitForTimeout(4000)
  const crash = await page.evaluate(() => window.kairo.game.state().then((s) => s.crash))
  expect(crash).toBeNull()
  const text = readFileSync(log, 'utf8')
  await page.evaluate(() => window.kairo.game.stop())
  await expect.poll(() => page.evaluate(() => window.kairo.game.state().then((s) => s.phase)), { timeout: 30_000 }).toBe('idle')
  return text
}

/** The mods Fabric says it loaded, with their versions. */
export const modsIn = (log: string) => new Map([...log.matchAll(/^\s+(?:\|?[-\\|]*\s*)*([a-z][a-z0-9_-]+) (\S+)(?: via .*)?\r?$/gm)].map((m) => [m[1]!, m[2]!]))
