import { copyFile, mkdir, readdir, realpath, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { LibraryResult } from '../../shared/api'
import { canCopyTo } from '../../shared/kairoMc'
import { copyInstallPicture } from '../background'
import { describeError, KairoError } from '../errors'
import { redact } from '../redact'
import { customDir, freeName, getCustom, newRecord, toInfo, writeCustom } from './custom'
import { insideInstalls, sharedGameDir } from './library'

// "Make a 26.4 copy": a new Kairo install for a newer Minecraft, with this
// one's Kairo settings. The original is only ever read. Worlds come along only
// if the player ticks them, as real copies (never links), because a world
// opened in a newer Minecraft may not open in the older one again. For the
// same reason the copy always plays in its own folder, even while the other
// installs share .minecraft.

/** What a copy starts with. Mods stay behind: they are made for the old Minecraft version. */
const KEPT = ['config', 'options.txt', 'servers.dat', 'resourcepacks']
/** Made by Kairo for the install it runs in: an update waiting to be put in place, repainted images, a helper program. */
const LEFT_OUT = new Set(['kairo', 'kairo-void'].flatMap((c) => ['update', 'look-pack', 'helper'].map((f) => `config/${c}/${f}`)))

/** Copies a file or folder. Links are followed, so nothing in the copy leads back to the original. */
async function copyTree(from: string, to: string, rel: string, above: string[] = []): Promise<void> {
  if (LEFT_OUT.has(rel) || /(^|\/)session\.lock$/.test(rel)) return
  const info = await stat(from).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return null // not there, or a link to nothing
    throw e
  })
  if (!info) return
  if (info.isFile()) return copyFile(from, to)
  if (!info.isDirectory()) return
  const real = await realpath(from)
  if (above.includes(real)) return // a link to a folder it is in
  await mkdir(to, { recursive: true })
  for (const name of await readdir(from)) await copyTree(join(from, name), join(to, name), `${rel}/${name}`, [...above, real])
}

/** A new install of the same edition for a newer Minecraft, with this one's Kairo settings (and its worlds, if asked). */
export async function copyKairoInstall(id: string, mc: string, worlds: boolean): Promise<LibraryResult> {
  try {
    const source = await getCustom(id)
    if (!source) throw new KairoError('unknown-version', 'This install no longer exists.')
    if (!source.kairo) throw new KairoError('unknown-version', 'That install has no Kairo.')
    if (!canCopyTo(source.mc, mc)) throw new KairoError('unknown-version', `Kairo can't be copied from Minecraft ${source.mc} to ${mc}.`)
    const copy = newRecord({
      name: freeName(`${source.name.slice(0, 36)} ${mc}`),
      mc,
      loader: 'fabric',
      look: source.look ?? null,
      ownFolder: true,
      kairo: { edition: source.kairo.edition, keepUpdated: source.kairo.keepUpdated, jar: null, deps: [] }
    })
    const from = (await sharedGameDir(id)) ?? customDir(source)
    const to = customDir(copy)
    if (!insideInstalls(to)) throw new KairoError('unknown-version', 'Unexpected install folder.')
    await mkdir(to) // fails if it's there: never into a folder that already has something
    try {
      for (const name of worlds ? [...KEPT, 'saves'] : KEPT) await copyTree(join(from, name), join(to, name), name)
      // Last, so a copy that stopped halfway is never listed as an install.
      await writeCustom(copy)
    } catch (error) {
      await rm(to, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
    await copyInstallPicture(source.id, copy.id).catch(() => undefined)
    return { ok: true, install: toInfo(copy) }
  } catch (error) {
    return { ok: false, error: describeError(error, redact) }
  }
}
