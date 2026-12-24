import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const data = realpathSync.native(mkdtempSync(join(tmpdir(), 'kairo-copy-')))
vi.mock('electron', () => ({ app: { getVersion: () => '0.0.0-test', getPath: () => data, isPackaged: false }, shell: {} }))

const { createKairoInstall, customDir, getCustom, listCustom, newRecord, writeCustom } = await import('../../src/main/installs/custom')
const { copyKairoInstall } = await import('../../src/main/installs/kairoCopy')
const { duplicateInstall, sharedGameDir } = await import('../../src/main/installs/library')
const { saveSettings } = await import('../../src/main/settings')
const { canCopyTo } = await import('../../src/shared/kairoMc')

const put = (dir: string, files: Record<string, string>) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
}
/** Every file under a folder with its text, to compare before and after. */
function snapshot(dir: string, at = ''): Record<string, string> {
  const out: Record<string, string> = {}
  for (const e of readdirSync(join(dir, at), { withFileTypes: true })) {
    const rel = at ? `${at}/${e.name}` : e.name
    if (e.isDirectory()) Object.assign(out, snapshot(dir, rel))
    else if (e.isFile()) out[rel] = readFileSync(join(dir, rel), 'utf8')
  }
  return out
}
const FILES = {
  'config/kairo/profiles/default.json': 'settings',
  'config/kairo/pack/totem.png': 'my totem',
  'config/kairo/update/kairo-0.6.0.jar': 'an update for 26.3',
  'config/kairo/look-pack/a.png': 'made by Kairo',
  'config/sodium-options.json': 'sodium',
  'options.txt': 'fov:1.0',
  'servers.dat': 'servers',
  'resourcepacks/pack.zip': 'pack',
  'mods/some-mod-26.3.jar': 'mod',
  'logs/latest.log': 'log',
  'saves/World/level.dat': 'world',
  'saves/World/session.lock': 'lock'
}

beforeEach(async () => {
  await saveSettings({ sharedMinecraft: false })
  delete process.env['KAIRO_DEV_MINECRAFT_DIR']
})

async function original(name: string) {
  const record = await createKairoInstall('kairo', name, '26.3')
  await writeCustom({ ...record, look: { accent: '#112233', rounding: 'soft' }, playMinutes: 90, kairo: { ...record.kairo!, keepUpdated: false } })
  put(customDir(record), FILES)
  return record
}

describe('Make a 26.4 copy', () => {
  it('takes the settings, leaves worlds and mods, and never touches the original', async () => {
    const source = await original('Mine')
    const before = snapshot(customDir(source))
    const r = await copyKairoInstall(source.id, '26.4', false)
    if (!r.ok) throw new Error(r.error.message)
    const copy = (await getCustom(r.install.id))!
    expect(copy).toMatchObject({ name: 'Mine 26.4', mc: '26.4', ownFolder: true, playMinutes: 0, versionId: null, mods: [], look: { accent: '#112233' } })
    expect(copy.kairo).toEqual({ edition: 'kairo', keepUpdated: false, jar: null, deps: [] })
    expect(Object.keys(snapshot(customDir(copy))).sort()).toEqual([
      'config/kairo/pack/totem.png', 'config/kairo/profiles/default.json', 'config/sodium-options.json', 'kairo-launcher.json', 'options.txt', 'resourcepacks/pack.zip', 'servers.dat'
    ])
    expect(snapshot(customDir(source))).toEqual(before)
    expect((await getCustom(source.id))!.mc).toBe('26.3')
  })

  it('copies worlds only when asked, as files of their own even behind a link', async () => {
    const source = await original('Linked')
    const elsewhere = join(data, 'elsewhere')
    put(elsewhere, { 'level.dat': 'linked world' })
    symlinkSync(elsewhere, join(customDir(source), 'saves', 'Linked'), 'junction')
    symlinkSync(join(customDir(source), 'saves'), join(customDir(source), 'saves', 'Round'), 'junction')
    const r = await copyKairoInstall(source.id, '26.4', true)
    if (!r.ok) throw new Error(r.error.message)
    const saves = join(customDir((await getCustom(r.install.id))!), 'saves')
    expect(lstatSync(join(saves, 'Linked')).isSymbolicLink()).toBe(false)
    writeFileSync(join(saves, 'Linked', 'level.dat'), 'opened in 26.4')
    writeFileSync(join(saves, 'World', 'level.dat'), 'opened in 26.4')
    expect(readFileSync(join(elsewhere, 'level.dat'), 'utf8')).toBe('linked world')
    expect(readFileSync(join(customDir(source), 'saves', 'World', 'level.dat'), 'utf8')).toBe('world')
    expect(existsSync(join(saves, 'World', 'session.lock'))).toBe(false)
  })

  it('reads a shared .minecraft but always plays in its own folder', async () => {
    const mc = join(data, 'dot-minecraft')
    put(mc, { 'config/kairo/profiles/default.json': 'shared settings', 'saves/Old/level.dat': 'old' })
    process.env['KAIRO_DEV_MINECRAFT_DIR'] = mc
    await saveSettings({ sharedMinecraft: true })
    const source = await original('Shared')
    expect(await sharedGameDir(source.id)).toBe(mc)
    const r = await copyKairoInstall(source.id, '26.4', false)
    if (!r.ok) throw new Error(r.error.message)
    expect(r.install.ownFolder).toBe(true)
    expect(await sharedGameDir(r.install.id)).toBeNull()
    expect(snapshot(customDir((await getCustom(r.install.id))!))['config/kairo/profiles/default.json']).toBe('shared settings')
    const again = await duplicateInstall(r.install.id)
    expect(again.ok && again.install.ownFolder).toBe(true)
  })

  it('refuses anything but a newer version of a Kairo install, and leaves nothing behind', async () => {
    expect(canCopyTo('26.3', '26.4')).toBe(true)
    for (const [from, to] of [['26.3', '26.3'], ['26.3.1', '26.3'], ['26.4.1', '26.3'], ['26.4.1', '26.4'], ['26.3', '27.0'], ['26.3', '../x']]) expect(canCopyTo(from!, to!), `${from} ${to}`).toBe(false)
    const fabric = newRecord({ name: 'Fabric', mc: '26.3', loader: 'fabric' })
    await writeCustom(fabric)
    const count = (await listCustom()).length
    expect((await copyKairoInstall(fabric.id, '26.4', false)).ok).toBe(false)
    expect((await copyKairoInstall('0123456789ab', '26.4', false)).ok).toBe(false)
    expect(await listCustom()).toHaveLength(count)
  })
})
