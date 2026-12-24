import { expect, test } from '@playwright/test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { close, modsIn, open, play, refresh, type Launcher } from './playing'

// Plays both editions on every Minecraft version Kairo is made for, first plain and then with addons, and checks in
// the game's own log what loaded. Opt-in, like the addon tests: it needs releases that may not be out yet, as folders.
//   KAIRO_TEST_KAIRO_DIR   every kairo-*.jar and kairo-void-*.jar of one Kairo release
//   KAIRO_TEST_ADDONS_DIR  a Mordsome/KairoAddons release (addons.json, SHA256SUMS.txt, jars)
// KAIRO_TEST_ONLY=26.4 plays one version only.

const KAIRO_DIR = process.env['KAIRO_TEST_KAIRO_DIR']
const ADDONS_DIR = process.env['KAIRO_TEST_ADDONS_DIR']
const LINES = ['26.4', '26.3'].filter((l) => !process.env['KAIRO_TEST_ONLY'] || process.env['KAIRO_TEST_ONLY'] === l)
const PARTS = ['animations', 'combat-effects', 'music']

test.skip(!KAIRO_DIR || !ADDONS_DIR, 'Set KAIRO_TEST_KAIRO_DIR and KAIRO_TEST_ADDONS_DIR to play every version.')

type Edition = 'kairo' | 'void'
interface Listed {
  id: string
  version: string
  editions: Edition[]
  conflicts?: string[]
}

let l: Launcher

test.beforeAll(async () => {
  l = await open('Version test ')
})
test.afterAll(() => close(l))

const catalogue = () => (JSON.parse(readFileSync(join(ADDONS_DIR!, 'addons.json'), 'utf8')) as { addons: Listed[] }).addons

for (const line of LINES) {
  for (const edition of ['kairo', 'void'] as const) {
    test(`${edition} on ${line}: plain, then with every addon that fits`, async () => {
      const { page, userData } = l
      const name = `Version test ${edition} ${line.replace('.', ' ')}`
      const r = await page.evaluate(({ edition, line, name }) => window.kairo.installs.create({ loader: edition, mc: line, extras: [], name }), { edition, line, name })
      if (!r.ok) throw new Error(`Could not make a ${line} install: ${JSON.stringify(r)}`)
      l.made.push({ id: r.install.id, name })
      await refresh(l)

      const all = catalogue()
      for (const a of all) await page.evaluate((id) => window.kairo.addons.uninstall(id), a.id).catch(() => undefined)
      const plain = modsIn(await play(l, name))
      expect(plain.get('minecraft')).toMatch(new RegExp(`^${line.replace('.', '\\.')}`))
      expect(plain.has('kairo')).toBe(true)
      expect(plain.has('sodium')).toBe(true)
      expect([...plain.keys()].filter((m) => m.startsWith('kairo-addon-') && edition === 'kairo')).toEqual([])
      const jars = readdirSync(join(userData, 'installs', name, 'mods')).filter((f) => f.startsWith('kairo'))
      expect(jars).toHaveLength(1)
      expect(jars[0]!.includes('-mc26.4-')).toBe(line === '26.4')

      // Menu looks exclude each other, so they're played one at a time, each with everything else.
      const fits = all.filter((a) => a.editions.includes(edition))
      const looks = fits.filter((a) => ['kairo-98', 'plastic-menus', 'themes'].includes(a.id))
      for (const look of looks) {
        const together = [...fits.filter((a) => !looks.includes(a) && !look.conflicts?.includes(a.id)), look]
        for (const a of together) {
          const done = await page.evaluate((id) => window.kairo.addons.install(id), a.id)
          expect(done.ok, `${a.id}: ${JSON.stringify(done)}`).toBe(true)
        }
        const log = await play(l, name)
        const mods = modsIn(log)
        for (const a of together) expect(mods.get(`kairo-addon-${a.id}`), `${a.id} on ${line}`).toBe(a.version)
        // The addons that plug into Kairo's sockets each say so; none may have been switched off for a mistake.
        const sockets = together.filter((a) => !PARTS.includes(a.id))
        expect((log.match(/Addon loaded: /g) ?? []).length).toBe(sockets.length)
        expect(log).not.toMatch(/(Addon|look|Background|Home menu|menus|preview) .*(failed|not loaded|was skipped|isn't in its jar)/)
        for (const a of together) await page.evaluate((id) => window.kairo.addons.uninstall(id), a.id)
      }
    })
  }
}
