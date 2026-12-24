// The Minecraft versions Kairo is made for, in one place. Add a line here when Kairo gets a jar for it.

/** Newest first. The first one is what a new Kairo install gets. */
export const KAIRO_MINECRAFT: readonly string[] = ['26.4', '26.3']
export const KAIRO_MC_DEFAULT = KAIRO_MINECRAFT[0]!

/** "26.4.1" and "26.4" are both the 26.4 line: one Kairo jar covers a line. */
export function mcLine(mc: string): string {
  return /^\d+\.\d+/.exec(mc)?.[0] ?? mc
}

/** The line whose jars have no Minecraft version in their name. Installs from before there was a choice are on it. */
export const PLAIN_LINE = '26.3'

/** Whether a Kairo install on this Minecraft can get a copy for that one: only a newer line, since worlds can't go back. */
export function canCopyTo(from: string, to: string): boolean {
  const old = KAIRO_MINECRAFT.indexOf(mcLine(from))
  const wanted = KAIRO_MINECRAFT.indexOf(to)
  return old >= 0 && wanted >= 0 && wanted < old
}

export interface KairoJarName {
  edition: 'kairo' | 'void'
  /** The Minecraft line the jar is for. */
  line: string
  version: string
}

/**
 * Reads a Kairo jar's name. Names are fixed (SPEC.md in KairoAddons, "Jar names"):
 * kairo-<version>.jar for Minecraft 26.3, kairo-mc26.4-<version>.jar for any newer
 * one, and the same with kairo-void. Launcher 0.2.0 only knows the first kind.
 */
export function kairoJarName(file: string): KairoJarName | null {
  const m = /^kairo(-void)?(?:-mc(\d+\.\d+))?-(\d[\w.+-]*)\.jar$/.exec(file)
  return m ? { edition: m[1] ? 'void' : 'kairo', line: m[2] ?? PLAIN_LINE, version: m[3]! } : null
}
