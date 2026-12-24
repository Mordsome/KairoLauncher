# How Kairo Launcher works

The technical details behind the launcher: where it keeps things, how every download is checked, and
how each kind of install works. For the short version, see the [README](../README.md).

## Updates

The launcher checks this repository's releases a few seconds after it starts and
every few hours (Settings → Launcher → "Update the launcher automatically"; you can also check
in Settings → About). An update downloads in the background, is checked against the SHA-512 in
the release's `latest.yml` and against Mordsome's release signature, and installs when you
restart the launcher; an unsigned update is never installed. It never restarts while
Minecraft is running.

## Privacy

No analytics, no telemetry, no accounts of our own. Logs and errors shown in the
launcher hide your user folder's name. The launcher only talks to
Microsoft/Xbox/Mojang, Fabric, NeoForge, Forge, Modrinth and GitHub (Kairo, the addons
list and addons from Mordsome/KairoAddons, launcher updates), as listed in Settings → Privacy.

See [SECURITY.md](../SECURITY.md) for how to report a problem, and
[SECURITY_REVIEW.md](SECURITY_REVIEW.md) for the review done before the first release.

## Develop

Needs Node.js 22.12 or newer.

| Command | What it does |
| --- | --- |
| `npm install` | Installs dependencies and downloads Electron |
| `npm run dev` | Runs the launcher with hot reload |
| `npm run dev:offline` | Same, plus a dev-only offline account so Vanilla can be launched without signing in |
| `npm run build` | Typechecks, then builds into `out/` |
| `npm start` | Runs the production build |
| `npm run test:e2e` | Builds, then clicks through every screen of the real app; screenshots land in `test-results/screens/` |
| `npm run test:launch` | Downloads and really launches Minecraft 26.4, 26.3, 1.20.1, 1.12.2 and 1.8.9 (several GB the first time) |
| `npm run dist:win` | Builds the Windows installer into `release/` |
| `npm run dist:linux` | Builds the Linux AppImage into `release/` (on Linux) |
| `npm run test:packaged` | Starts the packaged app from `release/` and checks it |
| `npm run icon` | Renders `build/icon.svg` to `build/icon.png` |

The offline account exists only in `--mode offline` builds (it is compiled out of every other
build) and refuses to work in a packaged app. It never ships in a release.

Layout: `src/main` (Electron main process), `src/preload` (the small typed API the UI gets),
`src/renderer` (React UI), `src/shared` (types and the CSP shared by both sides).

## Where the launcher keeps things

Everything lives in the app's data folder (`%APPDATA%\Kairo Launcher` on Windows):

| Folder | What's in it |
| --- | --- |
| `game/` | Minecraft versions, libraries and assets, shared by every install |
| `runtimes/` | Java runtimes from Mojang, one per Java version |
| `installs/<name>/` | One install: its own worlds, settings, mods and logs, plus `kairo-launcher.json` |
| `addons/` | Installed addons' jars, shared by every Kairo and Kairo Void install |
| `addons.json` | Which addons are installed, and where each one is used |
| `cache/` | The last version lists, Kairo release and addons list, used when the network is down |

Every download is checked: Mojang files against their SHA-1, Kairo jars against the
release's `SHA256SUMS.txt`, Modrinth files against their SHA-512, Fabric libraries against the
SHA-1 Fabric publishes. A file that doesn't match is deleted and fetched again; if it still
fails, the launcher says so instead of starting.

## Kairo installs

Kairo and Kairo Void are regular installs: make as many as you like with **New install** (in the
Library or the picker), each with its own name, worlds and mods. A Kairo install holds Fabric
Loader, Fabric API, Sodium and exactly one Kairo jar, from the newest release of
[Mordsome/Kairo](https://github.com/Mordsome/Kairo/releases) that has a jar for that edition and
Minecraft version and a `SHA256SUMS.txt`. Jars for Minecraft 26.3 are called `kairo-<version>.jar`
and `kairo-void-<version>.jar`; jars for a newer one have it in their name
(`kairo-mc26.4-<version>.jar`). The loader version and the mods come from the jar's own
`fabric.mod.json`, so they always fit together. The Minecraft versions Kairo is made for are one
list, `src/shared/kairoMc.ts`. Mods added from Modrinth never bring a second
Fabric API or Sodium.

With **Keep Kairo updated** on, every Play moves Kairo, Fabric Loader, Fabric API and Sodium to
the newest versions that match. It never changes the install's Minecraft version: a Kairo whose
own range doesn't fit is not used, and the install keeps the one it has. With it off, the install stays exactly as recorded. Files a
player adds to `mods/` are left alone; a Kairo jar of the other edition is removed.

## New install

**New install** makes Kairo or Kairo Void, Fabric, NeoForge, Forge or OptiFine, plain Minecraft, or
imports a modpack: pick a version (read live from each official source) and a name, then add
mods from Modrinth right away or later.

## Other installs and modpacks

**New install** builds an install from a loader and a Minecraft version, both read live from the
loader's official source, plus optional Sodium, Iris and Lithium from Modrinth (only offered
where Modrinth has them for that loader and version; their required dependencies come along).
Versions are chosen on the first Play and then kept.

| Loader | Where it comes from |
| --- | --- |
| Fabric | Fabric's meta and maven, checked against Fabric's SHA-1 |
| NeoForge | NeoForge's maven, checked against the `.sha1` it publishes |
| Forge | Forge asks launchers not to download it automatically (its download page's ads pay for it). The launcher opens Forge's own page; the player downloads the installer and picks it; it's checked against the SHA-1 Forge publishes before it's used. |
| OptiFine | Its licence forbids redistributing or automatically downloading it. The launcher opens optifine.net; the player downloads the jar and picks it. |

**Modpacks** (`.mrpack`) are untrusted input: every file path must stay inside the install
folder, every download must come from a service the launcher already talks to (in practice
Modrinth's CDN; packs that need anything else are refused, so the Privacy tab stays true), every
file is checked against the pack's SHA-512, and unpacked files have size limits. Fabric and
NeoForge packs install directly; Forge packs ask for the Forge installer the same way as above.
Quilt isn't supported.

## Library, settings and crashes

Plain Minecraft installs are real installs too (`installs/vanilla-<version>`), made the first
time a version is played. In the **Library**, an install's **⋯** button (or right-clicking it) has Mods, Logs,
Appearance, Open folder, Rename, Duplicate, Make a 26.4 copy (Kairo installs on an older Minecraft), Change version and Delete. Every install can be
renamed (only the name changes, not the folder), duplicated (worlds, settings and mods are
copied; logs and crash reports aren't), moved to another Minecraft version (the mods the
launcher added are swapped on the next Play; modpacks, Forge and OptiFine can't, since they're
tied to their version, and so is Kairo, which follows its release), or deleted, which moves the folder to the Recycle Bin / Trash. **Logs**
shows the game's output, live while it runs.

**Appearance** gives an install its own look: an accent colour (ready-made ones or any colour)
and corners (Round, Soft or Sharp). The launcher, the Pixel field and Aurora take that look
whenever the install is selected. Kairo Void is violet with sharp corners unless you change it.
Too dark or too light colours are adjusted so text stays readable. An install can also have its
own **background picture**, shown behind the launcher while it's selected (the Pixel field stays on
top if it's on; dim, blur and fit come from Settings). Pictures are checked by their real type
and size, copied into the launcher's data folder and shown only through `kairo-bg://`; a
duplicate gets its own copy and deleting the install deletes it. Settings → Launcher →
"Match the selected install" turns this off.

**Home layouts** (Settings → Launcher): Classic (big title on the left), Centred, Side panel
(one panel on the right, the background free) and Bottom bar.

## Accounts

The account button at the bottom of the rail opens a small menu: switch account, add one, or
**Manage accounts** (Settings → Account, with the account that plays on top and the others
below). Signing out always asks first. Each account's picture is the head of the skin it wears:
the launcher reads which skin from the Minecraft profile it already fetches, downloads only that
skin from Mojang's texture server (`textures.minecraft.net/texture/`), checks it's a real
64 × 64 skin and keeps it in the data folder; signing out deletes it. You can choose a picture
of your own instead, kept on this PC only.

Settings and the last selection are saved in `settings.json`. Every field is checked when it's
read and written; a file that can't be read is set aside as `settings.json.broken-<time>` and
the defaults are used.

When Minecraft closes with an error, Home says why in plain words where it can (out of
memory, Java refusing the memory setting, mods that don't fit together, Java too old) and
offers **Open crash report** (only a report inside that install's folder) and **View log**.

## Mods

In the Library, Fabric, NeoForge and Forge installs have a **Mods** button: search Modrinth (only
mods made for that install's loader and Minecraft version), sorted by best match, downloads,
followers, newest or recently updated. Pick several and install them together. Modrinth's search
matches loader and version separately, so every pick is also checked for a file made for exactly
that loader and version (a mod with only Forge 1.12.2 files never gets into a Fabric 26.3
install). Installs come with required dependencies
(each file checked against Modrinth's SHA-512), turn mods on and off (a turned-off mod is renamed
`.jar.disabled`, which loaders skip, and Play keeps it that way) or remove them. Mods added here
follow the install to a new Minecraft version. Icons come through `kairo-icon://`, which only
fetches icons Modrinth itself listed, and only real pictures.

## Addons

Addons are small official extras for Kairo and Kairo Void (the first one, Plastic Menus, gives
every Kairo menu a solid plastic look). Each is a small Fabric mod that plugs into sockets Kairo
0.3.0 and later provide. Kairo, the addons repository and the launcher all follow one contract,
`SPEC.md` in [Mordsome/KairoAddons](https://github.com/Mordsome/KairoAddons); section 5 is the
launcher's part.

**Where:** an **Addons** button on the left rail, shown only while a Kairo or Kairo Void install is
selected (other Minecraft never gets addons). It lists every addon with its icon, summary, version
the editions it's made for and a preview picture. Each one can be installed, updated and
uninstalled, and has a switch for Kairo and one for Kairo Void. Those are set once for the whole
launcher, not per install; an edition an addon isn't made for gets no switch. Addons are
listed under Themes, Effects, Fun, Tools and Other (the catalogue's `group`; empty groups have no
heading, an unknown group is Other). Two addons where either names the other in `conflicts` are never
on together for an edition they share: turning one on (or installing it) asks which one to keep, the
other is turned off only where they'd meet, each addon's page says what it doesn't go together with,
and Play never loads both even if the saved choices somehow say so.

**The list** is the newest release of Mordsome/KairoAddons (tagged `addons-<number>`, not a draft
or pre-release) that has `addons.json` and `SHA256SUMS.txt`. Like Kairo's own releases:

- files come only from that repository's release downloads;
- if the release has `SHA256SUMS.txt.sig`, it must be Mordsome's signature (the same key and
  scheme as Kairo's releases, over the `addons-<number>` tag), and with `requireKairoSignature`
  a release without one is skipped;
- `addons.json` must match its line in `SHA256SUMS.txt`, and every addon's jar must be listed
  there with the same hash, or that addon is left out;
- every field is checked for type and length; ids and file names must have exactly the shapes
  the contract allows (`kairo-addon-<id>-<version>.jar`), so a name is never a path;
- a catalogue with a schema the launcher doesn't know counts as "no addons", and while the
  repository has no releases the page simply says "No addons yet";
- when GitHub can't be reached, the last list that checked out is used.

**Installing** downloads the jar, checks its SHA-256 and that it really is that addon (its
`fabric.mod.json` id and version), and keeps it in `addons/`. **Updating** downloads the new
version the same way and deletes the old jar only once the new one has checked out; addons a
Kairo install uses update with "Keep Kairo updated". **Uninstalling** deletes the jar; options set
inside the game stay in that install's Kairo settings and come back if it's installed again. An
addon that leaves the list stays installed and usable. Installs and uninstalls wait while the game
runs; the choice can change any time and applies the next time the game starts.

**Playing** a Kairo or Kairo Void install passes exactly the addons that are installed, on for its
edition and compatible with it (its editions, Kairo version, Minecraft version and sockets
version), with Fabric Loader's `-Dfabric.addMods`. So addons never go into an install's `mods`
folder, every install shares one copy, and turning one off never moves a file. Each jar's hash is
checked again before every start. An addon that's on but can't be used is skipped, and Home (and
the game's log) says why in plain words, for example "Plastic Menus isn't loaded: it needs Kairo
0.3.0 or newer". If the player put an addon in an install's `mods` folder by hand, the launcher
doesn't pass its own copy too (Fabric would refuse two mods with one id). The launcher never runs,
unpacks or reads addon code; it reads `fabric.mod.json`, as for any mod.

Tests: `tests/unit/addons.test.ts` covers every refusal (wrong hashes, a catalogue that doesn't
match `SHA256SUMS.txt`, odd names, unknown schemas, wrong tags, hosts and signatures, a jar that
isn't the addon it says). `tests/launch/addons.spec.ts` plays Kairo and Kairo Void with a real
addon and checks the game's log; it needs a Kairo with the sockets and a real addons release, given
as folders through `KAIRO_TEST_KAIRO_DIR` and `KAIRO_TEST_ADDONS_DIR` (test builds only: these
are compiled out of releases, and the release check fails if they're ever in one).

## Restarting the game (Kairo 0.4.0 and later)

Kairo's Settings → About has **Restart the game**. A game can't start itself again, so the launcher
does it (`SPEC.md` of Mordsome/KairoAddons, section 6; `src/main/game/restart.ts`). Every Kairo and
Kairo Void launch gets `-Dkairo.launcher.restart=<file>`: a new file name in `restart/` in the data
folder, which doesn't exist yet. To restart, Kairo writes `restart` into it and closes normally. When
the game has exited, the launcher reads and deletes the file; if the game closed normally and the file
says exactly `restart`, it plays the same install again, as if Play was pressed. A crash, the Stop
button, a missing file or anything else in it never restarts, and since the file is gone after the
check, a game can't restart in a loop. Older Kairo ignores the property and shows "Close the game".

## Linux: the one-command install

[`install.sh`](../install.sh) installs the newest AppImage for the current user, without sudo:

1. It reads `latest-linux.yml` from `github.com/Mordsome/KairoLauncher/releases/latest/download/` and
   downloads the AppImage and its `.sig` from that release. It never fetches anything from anywhere
   else, and checks the version and file name before using them.
2. It checks the AppImage's SHA-512 against `latest-linux.yml`, and Mordsome's Ed25519 signature
   (the same key and signed text as the launcher's own updates) with OpenSSL 3. If either fails,
   nothing is installed. Without OpenSSL 3 it stops and prints the command to install it.
3. It puts the AppImage in `~/.local/share/kairo-launcher/KairoLauncher.AppImage` (a fixed name, so
   the launcher's updater replaces that same file), takes the icon out of the checked AppImage, and
   adds `~/.local/share/applications/kairo-launcher.desktop` and a `~/.local/bin/kairo-launcher`
   command.

Without FUSE 2, the command starts the AppImage with `APPIMAGE_EXTRACT_AND_RUN=1` (it unpacks itself
on each start), and the script prints the package to install for faster starts. On Ubuntu 24.04 and
newer, which blocks unprivileged user namespaces, it shows a one-rule AppArmor profile for Kairo
Launcher only and adds it with sudo if the player says yes. `--uninstall` removes the app, the menu
entry and the command, and keeps the player's data. `tests/unit/installScript.test.ts` runs the script
in a POSIX shell against a fake GitHub: it installs, refuses a changed AppImage, a moved signature and
odd release information, only ever asks for release addresses, and uninstalls.

## Game folder: your own .minecraft

Settings → Game → **Game folder**: each install keeps its own folders (the default), or **Share
with Minecraft**, which runs the game in the official launcher's `.minecraft`, so your worlds,
resource packs, shader packs and settings are there. It never breaks that folder:

- Mods never come from or go to `.minecraft/mods`: Fabric loads them from the install's own
  folder (`fabric.modsFolder`). So only Kairo, Kairo Void, plain Minecraft and Fabric installs
  share; NeoForge, Forge, OptiFine and modpacks keep their own folders.
- The launcher itself never writes, moves or deletes anything in `.minecraft`; only the game
  does, as it would from Mojang's launcher. Deleting an install never touches it.
- Before the first shared Play, it copies your `options.txt`, server list and `config` folder into
  its own data folder (`backups/`).

A world opened in a newer Minecraft may not open in an older one again; Minecraft offers to
back it up first.

## Backgrounds

Settings → Launcher → Background: the **Pixel field** (a calm dot grid with a soft cursor trail,
waves from the buttons you point at and click ripples; stars in Kairo Void), **Aurora** (slow, blurred
colour), or **Custom**, your own PNG, JPG, WebP or GIF. A custom picture is checked by its real
type and size (up to 50 MB and 8192 px), copied into the launcher's data folder under a made-up
name, and shown through `kairo-bg://`, which serves only that picture. **Reduce motion** (also on
when the system asks for it) keeps everything still. When nothing moves, the background uses no CPU.

## Releasing

See [RELEASING.md](RELEASING.md). Releases are built by GitHub Actions from a version
tag and wait as a draft until they're checked and published by hand.
