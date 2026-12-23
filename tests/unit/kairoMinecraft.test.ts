import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import type { GitHubRelease } from '../../src/main/kairo/github'

vi.mock('electron', () => ({ app: { getVersion: () => '0.0.0-test', getPath: () => tmpdir(), isPackaged: false }, shell: {} }))

const { candidates, isAnyKairoJar } = await import('../../src/main/kairo/github')
const { pickMinecraft } = await import('../../src/main/kairo/install')
const { cleanSettings, DEFAULT_SETTINGS } = await import('../../src/main/settings')
const { kairoJarName, mcLine } = await import('../../src/shared/kairoMc')

const NEW_NAMES = ['kairo-mc26.4-0.6.0.jar', 'kairo-void-mc26.4-0.6.0.jar', 'kairo-addon-music-mc26.4-2.6.0.jar']

function release(version: string, names: string[], patch: Partial<GitHubRelease> = {}): GitHubRelease {
  return {
    tag_name: `v${version}`,
    draft: false,
    prerelease: false,
    published_at: '2027-01-01T00:00:00Z',
    assets: [...names, 'SHA256SUMS.txt'].map((name) => ({ name, size: 1, browser_download_url: `https://github.com/Mordsome/Kairo/releases/download/v${version}/${name}` })),
    ...patch
  }
}
const V050 = release('0.5.0', ['kairo-0.5.0.jar', 'kairo-void-0.5.0.jar'])
const V060 = release('0.6.0', ['kairo-0.6.0.jar', 'kairo-void-0.6.0.jar', 'kairo-mc26.4-0.6.0.jar', 'kairo-void-mc26.4-0.6.0.jar'])
const V070 = release('0.7.0', ['kairo-mc26.4-0.7.0.jar', 'kairo-void-mc26.4-0.7.0.jar'])

describe('Kairo jars and Minecraft versions', () => {
  it('reads the fixed names', () => {
    expect(kairoJarName('kairo-0.6.0.jar')).toEqual({ edition: 'kairo', line: '26.3', version: '0.6.0' })
    expect(kairoJarName('kairo-void-mc26.4-0.6.0.jar')).toEqual({ edition: 'void', line: '26.4', version: '0.6.0' })
    expect(kairoJarName('kairo-addon-music-2.6.0.jar')).toBeNull()
    expect(kairoJarName('kairo-mc26.4.jar')).toBeNull()
    expect(mcLine('26.4.1')).toBe('26.4')
    // Both kinds count as "a Kairo jar", so an install never ends up with two.
    expect(isAnyKairoJar('kairo-mc26.4-0.6.0.jar') && isAnyKairoJar('kairo-void-0.6.0.jar')).toBe(true)
  })

  it("launcher 0.2.0's rules never match the new names", () => {
    const old = [/^kairo-(\d[\w.+-]*)\.jar$/, /^kairo-void-(\d[\w.+-]*)\.jar$/]
    for (const name of NEW_NAMES) expect(old.some((r) => r.test(name)), name).toBe(false)
    expect(old[0]!.test('kairo-0.6.0+26.4.jar')).toBe(true) // why the version isn't written like this
  })

  it('picks by edition and Minecraft version, newest first', () => {
    const list = [V070, V050, V060]
    expect(candidates(list, 'kairo', '26.3').map((c) => c.jar.name)).toEqual(['kairo-0.6.0.jar', 'kairo-0.5.0.jar'])
    expect(candidates(list, 'void', '26.4').map((c) => c.jar.name)).toEqual(['kairo-void-mc26.4-0.7.0.jar', 'kairo-void-mc26.4-0.6.0.jar'])
    expect(candidates([V070], 'kairo', '26.3')).toEqual([])
    expect(candidates([release('0.6.0', ['kairo-0.6.0.jar'], { draft: true })], 'kairo', '26.3')).toEqual([])
  })

  it("never changes a played install's Minecraft version", () => {
    const mojang = ['26.4.1', '26.4', '26.3.1', '26.3', '26.2']
    expect(pickMinecraft('~26.3', '26.3', '26.3', mojang)).toBe('26.3') // not 26.3.1 either
    expect(() => pickMinecraft('~26.4', '26.3', '26.3', mojang)).toThrow(/this install has 26.3/)
    expect(pickMinecraft('~26.3', null, '26.3', mojang)).toBe('26.3.1') // new installs: the newest of their line
    expect(pickMinecraft('>=26.3', null, '26.3', mojang)).toBe('26.3.1') // a wide range doesn't move them either
    expect(() => pickMinecraft('~26.4', null, '26.3', mojang)).toThrow()
  })

  it("reads old settings with 'lite' in them", () => {
    const out = cleanSettings({ ...DEFAULT_SETTINGS, memoryGB: 8, lastSelection: { edition: 'lite', mc: '1.8.9', installId: null } })
    expect(out.lastSelection).toBeNull()
    expect(out.memoryGB).toBe(8)
  })
})
