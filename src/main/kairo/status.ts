import type { KairoStatus } from '../../shared/api'
import { KAIRO_MC_DEFAULT } from '../../shared/kairoMc'
import { latestKairoRelease } from './github'

export async function kairoStatus(): Promise<KairoStatus> {
  const latest = await latestKairoRelease('kairo', KAIRO_MC_DEFAULT).then(
    (r) => ({ version: r.version, notes: r.notes ?? null }),
    () => null
  )
  return { latest }
}
