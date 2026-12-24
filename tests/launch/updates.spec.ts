import { expect, test } from '@playwright/test'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { close, open, play, refresh, type Launcher } from './playing'

// An install with an older Kairo gets the new one, keeps every setting and stays on its Minecraft; then "Make a 26.4
// copy" takes those settings to 26.4. Opt-in, with releases as folders of jars:
//   KAIRO_TEST_OLD_DIRS    folders with an older kairo-<v>.jar and kairo-void-<v>.jar, separated by ;
//   KAIRO_TEST_KAIRO_DIR   the new release's jars, for every Minecraft

const OLD = (process.env['KAIRO_TEST_OLD_DIRS'] ?? '').split(';').filter(Boolean)
const NEW = process.env['KAIRO_TEST_KAIRO_DIR']
test.skip(OLD.length === 0 || !NEW, 'Set KAIRO_TEST_OLD_DIRS and KAIRO_TEST_KAIRO_DIR to test updating.')

let l: Launcher
test.beforeAll(async () => {
  l = await open('Update test ')
})
test.afterAll(() => close(l))

const useRelease = (dir: string) =>
  l.app.evaluate((_, d) => {
    process.env['KAIRO_TEST_KAIRO_DIR'] = d
  }, dir)

type Json = string | number | boolean | null | Json[] | { [k: string]: Json }
/** Every setting in a profile, as "holders.client.settings.accent" -> value. */
function flat(v: Json, at = ''): Map<string, string> {
  if (v === null || typeof v !== 'object') return new Map([[at, JSON.stringify(v)]])
  if (Array.isArray(v)) return new Map([[at, JSON.stringify(v)]])
  return new Map(Object.entries(v).flatMap(([k, x]) => [...flat(x, at ? `${at}.${k}` : k)]))
}
const profile = (name: string) => join(l.userData, 'installs', name, 'config', 'kairo', 'profiles', 'default.json')
const read = (name: string) => flat(JSON.parse(readFileSync(profile(name), 'utf8')) as Json)
const kairoJars = (name: string) => readdirSync(join(l.userData, 'installs', name, 'mods')).filter((f) => f.startsWith('kairo'))

// The ring Kairo came with before 0.5.0 becomes the one it comes with now; a ring the player made stays (see Kairo's
// ConfigMigrator). The old one isn't lost: Settings moves to a corner.
const OLD_RING = /^"MODS,SETTINGS,PVP,(EFFECTS,)?VISUALS,LAYOUT,COSMETICS"$/

/** Turns every switch around and changes the accent, as if the player had been through all of it. */
function change(name: string): void {
  const has050 = read(name).has('holders.client.settings.menu_font')
  const turn = (v: Json, key = ''): Json => {
    // First-run and warning answers decide which screen the game opens with, so they stay. Wallpaper colours choose the
    // accent by themselves when they're on.
    if (key === 'wallpaper_colors') return false
    // Notes of what's already done, not choices; and since 0.5.0 "Client fonts" only follows the font that's picked.
    if (key === 'moved' || key === 'own_style_decided' || (key === 'custom_fonts' && has050)) return v
    if (typeof v === 'boolean') return /onboard|warn|seen|welcome|intro/i.test(key) ? v : !v
    if (key === 'accent') return '#FF12AB34'
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return v
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, turn(x, k)]))
  }
  writeFileSync(profile(name), JSON.stringify(turn(JSON.parse(readFileSync(profile(name), 'utf8')) as Json), null, 2))
}

/** What the player had and doesn't have any more (or differently). */
const lost = (before: Map<string, string>, after: Map<string, string>) =>
  [...before].filter(([k, v]) => k !== 'configVersion' && !(k.endsWith('.ring_segments') && OLD_RING.test(v)) && after.get(k) !== v).map(([k, v]) => `${k}: ${v} -> ${after.get(k)}`)

for (const old of OLD) {
  for (const edition of ['kairo', 'void'] as const) {
    test(`${edition} from ${old.split(/[\\/]/).pop()}: updates on 26.3, then a 26.4 copy`, async () => {
      const { page } = l
      const name = `Update test ${edition} ${OLD.indexOf(old) + 1}`
      await useRelease(old)
      const r = await page.evaluate(({ edition, name }) => window.kairo.installs.create({ loader: edition, mc: '26.3', extras: [], name }), { edition, name })
      if (!r.ok) throw new Error(JSON.stringify(r))
      l.made.push({ id: r.install.id, name })
      await refresh(l)
      await play(l, name)
      const [oldJar] = kairoJars(name)
      expect(existsSync(profile(name))).toBe(true)
      change(name)
      const mine = read(name)
      expect(mine.size).toBeGreaterThan(100)

      await useRelease(NEW!)
      await refresh(l)
      await play(l, name)
      const jars = kairoJars(name)
      expect(jars).toHaveLength(1)
      expect(jars[0]).not.toBe(oldJar)
      expect(jars[0]).not.toContain('-mc26.4-')
      expect(lost(mine, read(name))).toEqual([])

      const copy = await page.evaluate((id) => window.kairo.installs.copyKairo(id, '26.4', false), r.install.id)
      if (!copy.ok) throw new Error(JSON.stringify(copy))
      l.made.push({ id: copy.install.id, name: copy.install.name })
      expect(copy.install.mc).toMatch(/^26\.4/)
      await refresh(l)
      await play(l, copy.install.name)
      expect(kairoJars(copy.install.name)).toEqual([expect.stringContaining('-mc26.4-')])
      expect(lost(mine, read(copy.install.name))).toEqual([])
      // The original is still what it was.
      expect(kairoJars(name)).toEqual(jars)
      console.log(`${name}: ${oldJar} -> ${jars[0]} -> ${kairoJars(copy.install.name)[0]}, ${mine.size} settings kept`)
    })
  }
}
