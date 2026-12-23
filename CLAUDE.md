# Kairo Launcher

The desktop launcher for Kairo and Kairo Void (Electron, React, TypeScript; Windows NSIS installer and Linux
AppImage). It signs players in with Microsoft, installs Kairo, Kairo Void, vanilla, Fabric, NeoForge/Forge and
modpacks, and installs Kairo addons from the KairoAddons catalogue. GPL-3.0. The UI never renders release text as HTML.

- Develop: `npm run dev` (or `npm run dev:offline` with the built-in test data).
- Check: `npm run typecheck`, `npm run test:unit`, `npm run test:e2e` (Playwright; `tests/e2e/screens.spec.ts`
  saves a screenshot of every screen to `test-results/screens`: look at them), `npm run build`.
- Release: `npm run dist:win` / `npm run dist:linux`, then the signed builds (`npm run release:sign`).
- Test data (`src/main/testRelease.ts`, `tests/helpers`) must only ever show in tests and offline mode.
- The Minecraft versions Kairo is made for: one list, `src/shared/kairoMc.ts`.
- How it works: `docs/HOW_IT_WORKS.md`. The addon contract is KairoAddons' `SPEC.md`.

## The three repos, and the release order

Kairo is three GitHub repos that ship together and must match (names "Kairo" and "Kairo Void", colours ice #7FD8FF,
violet #B07BFF and the logo's orange #FF9A52, the same ring logo, Outfit and JetBrains Mono, the same addon names and
summaries, full version numbers like "0.5.0"):

- **Mordsome/Kairo**: the client. One codebase builds `kairo-<v>.jar`, `kairo-void-<v>.jar` and the three part addons
  (`kairo-addon-animations/combat-effects/music-<2.minor.patch>.jar`), all attached to the Kairo release.
- **Mordsome/KairoAddons**: the addon catalogue (`SPEC.md` is the contract). Its `addons-N` release lists every addon;
  the part addons' jars are taken from the Kairo release, not rebuilt.
- **Mordsome/KairoLauncher**: the desktop launcher. It installs Kairo and Kairo Void from Kairo's releases and addons
  from the latest `addons-N`, and reads release notes for Home.

### Jar names (fixed, never change them)

| Jar | Name |
|---|---|
| For Minecraft 26.3 | `kairo-<version>.jar`, `kairo-void-<version>.jar`, `kairo-addon-<part>-<version>.jar` |
| For any newer Minecraft | `kairo-mc26.4-<version>.jar`, `kairo-void-mc26.4-<version>.jar`, `kairo-addon-<part>-mc26.4-<version>.jar` |

`26.4` is the Minecraft line (26.4.1 is on it too). Kairo 0.4.0's updater and launcher 0.2.0 don't check the Minecraft
version, but they only match the first kind, so they never take a jar for a newer one. A name like
`kairo-0.6.0+26.4.jar` would break that. Both repos have a test that runs the old rules over the new names.

### Release order

Release in this order, every one published (never a draft: the updaters only see published releases):
1. Kairo `v<version>` (both client jars + the three part jars + `SHA256SUMS.txt`)
2. KairoAddons `addons-N` (takes the part jars from that Kairo release)
3. Kairo Launcher `v<version>` (signed builds)

Git: commit as `Mordsome <169396653+Mordsome@users.noreply.github.com>`, never a real name, email or local path. No
`Co-Authored-By` or "Generated with" lines in commits, tags, pull requests or release notes. Local `pre-commit`,
`commit-msg` and `pre-push` hooks check this: never skip them. Nothing is pushed, tagged or published without the
owner's OK for that release.
