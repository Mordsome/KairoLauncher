import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { KairoError } from '../errors'
import { fetchJson, fetchOk } from '../net/http'
import { dataPaths } from '../paths'
import { RELEASE_KEY, REQUIRE_KAIRO_SIGNATURE } from '../releaseKey'
import { hashFile, kairoStatement, verifyStatement } from '../signature'
import { TEST_FILE, testKairoDir } from '../testRelease'
import type { PatchNotes } from '../../shared/api'
import { kairoJarName, mcLine } from '../../shared/kairoMc'
import { compareVersions } from './semver'
import { editionNotes, notePoints } from './notes'

// Kairo releases on GitHub. A release counts for an install only if it has the
// jar for that edition and Minecraft version, and a SHA256SUMS.txt that lists
// it: anything we can't verify is never installed.
// If the release has a SHA256SUMS.txt.sig (Mordsome's signature, see
// src/main/signature.ts) it must check out; with requireKairoSignature in
// config/release-key.json, releases without one are skipped too.

const RELEASES_URL = 'https://api.github.com/repos/Mordsome/Kairo/releases?per_page=15'
const DOWNLOAD_PREFIX = 'https://github.com/Mordsome/Kairo/releases/download/'
const MAX_AGE = 10 * 60 * 1000

export type KairoEdition = 'kairo' | 'void'

export interface KairoJar {
  filename: string
  url: string
  sha256: string
  size: number
}

export interface KairoRelease {
  tag: string
  version: string
  publishedAt: string
  /** The jar for the edition and Minecraft version asked for. */
  jar: KairoJar
  /** Missing in releases cached by older launchers. */
  notes?: PatchNotes
}

export interface GitHubRelease {
  tag_name: string
  draft: boolean
  prerelease: boolean
  published_at: string
  body?: string | null
  html_url?: string
  assets: { name: string; size: number; browser_download_url: string }[]
}

/** Parses "hex  filename" lines (sha256sum format, optional * for binary mode). */
export function parseSha256Sums(text: string): Map<string, string> {
  const sums = new Map<string, string>()
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(\S+)\s*$/.exec(line.trim())
    if (m) sums.set(m[2]!, m[1]!.toLowerCase())
  }
  return sums
}

const isFor = (name: string, edition: KairoEdition, line: string): boolean => {
  const n = kairoJarName(name)
  return n !== null && n.edition === edition && n.line === line
}

let listed: { at: number; releases: GitHubRelease[] } | null = null
const memory = new Map<string, { at: number; release: KairoRelease }>()

/** GitHub's list, asked for at most once every ten minutes whatever is looked up in it. */
async function releaseList(signal?: AbortSignal): Promise<GitHubRelease[]> {
  if (listed && Date.now() - listed.at < MAX_AGE) return listed.releases
  const releases = await fetchJson<GitHubRelease[]>(RELEASES_URL, {
    signal,
    headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' }
  })
  listed = { at: Date.now(), releases }
  return releases
}

/** Releases with a jar for this edition and Minecraft line, newest version first. */
export function candidates(releases: GitHubRelease[], edition: KairoEdition, line: string): { release: GitHubRelease; jar: GitHubRelease['assets'][number]; version: string }[] {
  return releases
    .filter((r) => !r.draft && !r.prerelease)
    .flatMap((release) => {
      const jar = release.assets.find((a) => isFor(a.name, edition, line))
      return jar ? [{ release, jar, version: kairoJarName(jar.name)!.version }] : []
    })
    .sort((a, b) => compareVersions(b.version, a.version))
}

async function resolveLatest(edition: KairoEdition, line: string, signal?: AbortSignal): Promise<KairoRelease> {
  for (const { release: r, jar, version } of candidates(await releaseList(signal), edition, line)) {
    const asset = (name: string) => r.assets.find((a) => a.name === name)
    const sumsAsset = asset('SHA256SUMS.txt')
    if (!sumsAsset) continue
    // Only follow download links into Mordsome's own release pages.
    if (![jar, sumsAsset].every((a) => a.browser_download_url.startsWith(DOWNLOAD_PREFIX))) continue

    const sumsBytes = Buffer.from(await (await fetchOk(sumsAsset.browser_download_url, { signal })).arrayBuffer())
    const sigAsset = asset('SHA256SUMS.txt.sig')
    if (sigAsset || REQUIRE_KAIRO_SIGNATURE) {
      if (!sigAsset || !sigAsset.browser_download_url.startsWith(DOWNLOAD_PREFIX)) continue
      const signature = await (await fetchOk(sigAsset.browser_download_url, { signal })).text()
      const sha256 = createHash('sha256').update(sumsBytes).digest('hex')
      if (!verifyStatement(RELEASE_KEY, kairoStatement(r.tag_name, sha256), signature)) continue
    }
    const sum = parseSha256Sums(sumsBytes.toString('utf8')).get(jar.name)
    if (!sum) continue
    return {
      tag: r.tag_name,
      version,
      publishedAt: r.published_at,
      notes: {
        points: notePoints(r.body),
        byEdition: editionNotes(r.body),
        // Only ever a link into Mordsome's own release pages.
        url: typeof r.html_url === 'string' && r.html_url.startsWith('https://github.com/Mordsome/Kairo/releases/') ? r.html_url : null
      },
      jar: { filename: jar.name, url: jar.browser_download_url, sha256: sum, size: jar.size }
    }
  }
  throw new KairoError('http-status', `GitHub has no ${edition === 'void' ? 'Kairo Void' : 'Kairo'} for Minecraft ${line} with a SHA256SUMS.txt (and a valid signature, if it has one) yet.`)
}

/** Test builds only: a local folder of jars, used as the newest release. */
async function localRelease(dir: string, edition: KairoEdition, line: string): Promise<KairoRelease> {
  const name = (await readdir(dir)).find((n) => isFor(n, edition, line))
  if (!name) throw new KairoError('http-status', `The test Kairo folder has no ${edition} jar for Minecraft ${line}.`)
  const path = join(dir, name)
  const version = kairoJarName(name)!.version
  return {
    tag: `v${version}`,
    version,
    publishedAt: new Date(0).toISOString(),
    notes: { points: [], url: null },
    jar: { filename: name, url: `${TEST_FILE}${path}`, sha256: await hashFile(path, 'sha256'), size: (await stat(path)).size }
  }
}

/** The newest verifiable release for this edition and Minecraft version; the last one seen when GitHub can't be reached. */
export async function latestKairoRelease(edition: KairoEdition, mc: string, signal?: AbortSignal): Promise<KairoRelease> {
  const line = mcLine(mc)
  const local = testKairoDir()
  if (local) return localRelease(local, edition, line)
  const key = `${edition}-${line}`
  const known = memory.get(key)
  if (known && Date.now() - known.at < MAX_AGE) return known.release
  const cacheFile = join(dataPaths().cache, `kairo-release-${key.replace(/[^\w.-]/g, '_')}.json`)
  try {
    const release = await resolveLatest(edition, line, signal)
    memory.set(key, { at: Date.now(), release })
    await mkdir(dataPaths().cache, { recursive: true })
    await writeFile(cacheFile, JSON.stringify(release))
    return release
  } catch (error) {
    try {
      return JSON.parse(await readFile(cacheFile, 'utf8')) as KairoRelease
    } catch {
      throw error
    }
  }
}

/** Matches either edition's jar name, any version, any Minecraft. Used to keep them apart. */
export function isAnyKairoJar(filename: string): boolean {
  return kairoJarName(filename) !== null
}
