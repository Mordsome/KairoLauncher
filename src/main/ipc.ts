import { app, BrowserWindow, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { totalmem } from 'node:os'
import { IPC, type AppInfo, type CustomLoader, type KairoEdition, type PlayRequest, type Platform, type SignInResult } from '../shared/api'
import { devOfflineAccount, devOfflineForced } from './account/devOffline'
import { minecraftDir } from './minecraftDir'
import { redact } from './redact'
import { accounts } from './auth/accounts'
import { describeAuthError } from './auth/errors'
import { listVersions } from './game/manifest'
import type { GameSession } from './game/session'
import { kairoStatus } from './kairo/status'
import { adoptKairoInstalls, adoptVanillaFolders, isLook, listCustom, toInfo } from './installs/custom'
import { copyKairoInstall } from './installs/kairoCopy'
import { changeVersion, deleteInstall, duplicateInstall, openInstallFolder, refDir, renameInstall, setInstallLook, setKairoKeepUpdated, sharedGameDir } from './installs/library'
import { checkCustomJava } from './game/java'
import { loadSettings, saveSettings } from './settings'
import { checkForUpdate, installUpdate, updateState } from './updater'
import { backgroundFiles, importBackground, isSlot, pickBackground, removeBackground } from './background'
import { checkMod, installMods, listMods, MOD_SORTS, removeMod, searchMods, setModEnabled } from './installs/mods'
import { describeError, KairoError } from './errors'
import { addonsState, installAddon, setAddonChoice, uninstallAddon } from './addons/addons'
import { ADDON_ID } from './addons/catalogue'
import { dialog } from 'electron'
import { createCustom, importModpack, openDownloadPage } from './loaders/create'
import { availableExtras } from './loaders/extras'
import { loaderVersions } from './loaders/meta'
import { isAppUrl } from './origin'
import { openExternalSafe } from './security'

// Only the launcher's own page may call in. Anything else is dropped.
function fromApp(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url
  return typeof url === 'string' && isAppUrl(url)
}

function platform(): Platform {
  const p = process.platform
  return p === 'win32' || p === 'darwin' || p === 'linux' ? p : 'other'
}

const totalMemoryMB = () => Math.round(totalmem() / (1024 * 1024))

function isLoader(value: unknown): value is CustomLoader {
  return value === 'fabric' || value === 'neoforge' || value === 'forge' || value === 'optifine'
}

const isMc = (value: unknown): value is string => typeof value === 'string' && /^[\w.-]{1,32}$/.test(value)

function isEdition(value: unknown): value is KairoEdition {
  return value === 'kairo' || value === 'void'
}

/** Checks every field: the renderer is treated as untrusted. */
export function parsePlayRequest(raw: unknown): PlayRequest | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const t = r['target'] as Record<string, unknown> | undefined
  let target: PlayRequest['target']
  if (t?.['kind'] === 'vanilla' && typeof t['mc'] === 'string' && /^[\w.\- ]{1,64}$/.test(t['mc'])) {
    target = { kind: 'vanilla', mc: t['mc'] }
  } else if (t?.['kind'] === 'custom' && typeof t['id'] === 'string' && /^[0-9a-f]{12}$/.test(t['id'])) {
    target = { kind: 'custom', id: t['id'] }
  } else {
    return null
  }

  const memoryGB = r['memoryGB']
  const maxGB = Math.max(2, Math.floor(totalMemoryMB() / 1024))
  if (typeof memoryGB !== 'number' || !Number.isInteger(memoryGB) || memoryGB < 1 || memoryGB > Math.min(64, maxGB)) return null

  const javaPath = r['javaPath']
  if (javaPath !== null && (typeof javaPath !== 'string' || javaPath.length > 1024 || javaPath.trim() === '')) return null

  if (typeof r['fullscreen'] !== 'boolean' || typeof r['hideWhilePlaying'] !== 'boolean') return null

  return {
    target,
    memoryGB,
    javaPath: javaPath === null ? null : javaPath.trim(),
    fullscreen: r['fullscreen'],
    hideWhilePlaying: r['hideWhilePlaying']
  }
}

export function registerIpc(session: GameSession): void {
  ipcMain.on(IPC.windowMinimize, (event) => {
    if (fromApp(event)) BrowserWindow.fromWebContents(event.sender)?.minimize()
  })

  ipcMain.on(IPC.windowClose, (event) => {
    if (fromApp(event)) BrowserWindow.fromWebContents(event.sender)?.close()
  })

  ipcMain.handle(IPC.appInfo, (event): AppInfo => {
    if (!fromApp(event)) throw new Error('Not allowed')
    return {
      version: app.getVersion(),
      platform: platform(),
      totalMemoryMB: totalMemoryMB(),
      devOfflineName: devOfflineAccount()?.name ?? null,
      minecraftFolder: (() => {
        const dir = minecraftDir()
        return dir ? redact(dir) : null
      })()
    }
  })

  const isInstall = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{12}$/.test(v)
  const modsBusy = { ok: false as const, error: { title: 'Minecraft is running', message: 'Close the game first, then change its mods.' } }
  const modsResult = (work: Promise<import('../shared/api').InstalledMod[]>) =>
    work.then(
      (mods) => ({ ok: true as const, mods }),
      (error: unknown) => ({ ok: false as const, error: describeError(error) })
    )

  ipcMain.handle(IPC.modsList, (event, id: unknown) => {
    if (!fromApp(event) || !isInstall(id)) throw new Error('Not allowed')
    return modsResult(listMods(id))
  })

  ipcMain.handle(IPC.modsSearch, (event, id: unknown, query: unknown, offset: unknown, sort: unknown) => {
    if (!fromApp(event) || !isInstall(id) || typeof query !== 'string' || query.length > 200) throw new Error('Not allowed')
    if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0 || offset > 10_000) throw new Error('Not allowed')
    if (!MOD_SORTS.includes(sort as never)) throw new Error('Not allowed')
    return searchMods(id, query, offset, sort as (typeof MOD_SORTS)[number]).then(
      (search) => ({ ok: true as const, search }),
      (error: unknown) => ({ ok: false as const, error: describeError(error) })
    )
  })

  const isProject = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9]{8}$/.test(v)

  ipcMain.handle(IPC.modsCheck, (event, id: unknown, projectId: unknown) => {
    if (!fromApp(event) || !isInstall(id) || !isProject(projectId)) throw new Error('Not allowed')
    return checkMod(id, projectId).catch((error: unknown) => ({ ok: false as const, message: describeError(error).message }))
  })

  ipcMain.handle(IPC.modsInstall, (event, id: unknown, projectIds: unknown) => {
    if (!fromApp(event) || !isInstall(id) || !Array.isArray(projectIds) || projectIds.length < 1 || projectIds.length > 50 || !projectIds.every(isProject)) {
      throw new Error('Not allowed')
    }
    return session.current().phase === 'idle' ? modsResult(installMods(id, projectIds)) : modsBusy
  })

  ipcMain.handle(IPC.modsSetEnabled, (event, id: unknown, file: unknown, enabled: unknown) => {
    if (!fromApp(event) || !isInstall(id) || typeof file !== 'string' || typeof enabled !== 'boolean') throw new Error('Not allowed')
    return session.current().phase === 'idle' ? modsResult(setModEnabled(id, file, enabled)) : modsBusy
  })

  ipcMain.handle(IPC.modsRemove, (event, id: unknown, file: unknown) => {
    if (!fromApp(event) || !isInstall(id) || typeof file !== 'string') throw new Error('Not allowed')
    return session.current().phase === 'idle' ? modsResult(removeMod(id, file)) : modsBusy
  })

  // Addons: chosen once for the whole launcher; changes apply the next time the game starts.
  const isAddon = (v: unknown): v is string => typeof v === 'string' && ADDON_ID.test(v)
  const isChoice = (v: unknown): v is import('../shared/api').AddonChoice => v === 'both' || v === 'kairo' || v === 'void' || v === 'off'
  const addonsResult = async (work: () => Promise<import('../shared/api').AddonClash | null | void>) => {
    try {
      const clash = await work()
      return { ok: true as const, state: await addonsState(), ...(clash ? { clash } : {}) }
    } catch (error) {
      return { ok: false as const, error: describeError(error, redact), state: await addonsState() }
    }
  }
  // A running game has the jars open (Windows won't delete them): installs and uninstalls wait for it to close.
  const whenIdle = <T>(work: () => Promise<T>) => async () => {
    if (session.current().phase !== 'idle') throw new KairoError('unknown-version', 'Close the game first, then try again.')
    return work()
  }

  ipcMain.handle(IPC.addonsState, (event, fresh: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed')
    return addonsState(fresh === true)
  })

  ipcMain.handle(IPC.addonsInstall, (event, id: unknown) => {
    if (!fromApp(event) || !isAddon(id)) throw new Error('Not allowed')
    return addonsResult(whenIdle(() => installAddon(id)))
  })

  ipcMain.handle(IPC.addonsUninstall, (event, id: unknown) => {
    if (!fromApp(event) || !isAddon(id)) throw new Error('Not allowed')
    return addonsResult(whenIdle(() => uninstallAddon(id)))
  })

  ipcMain.handle(IPC.addonsSetChoice, (event, id: unknown, choice: unknown, keep: unknown) => {
    if (!fromApp(event) || !isAddon(id) || !isChoice(choice) || (keep !== null && keep !== undefined && keep !== 'this' && keep !== 'other')) {
      throw new Error('Not allowed')
    }
    return addonsResult(() => setAddonChoice(id, choice, keep ?? undefined))
  })

  ipcMain.handle(IPC.backgroundFiles, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed')
    return backgroundFiles()
  })

  ipcMain.handle(IPC.backgroundPick, (event, slot: unknown) => {
    if (!fromApp(event) || !isSlot(slot)) throw new Error('Not allowed')
    return pickBackground(slot, BrowserWindow.fromWebContents(event.sender))
  })

  ipcMain.handle(IPC.backgroundImport, (event, slot: unknown, bytes: unknown) => {
    if (!fromApp(event) || !isSlot(slot) || !(bytes instanceof Uint8Array)) throw new Error('Not allowed')
    return importBackground(slot, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
  })

  ipcMain.handle(IPC.backgroundRemove, (event, slot: unknown) => {
    if (!fromApp(event) || !isSlot(slot)) throw new Error('Not allowed')
    return removeBackground(slot)
  })

  ipcMain.handle(IPC.updateState, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed')
    return updateState()
  })

  ipcMain.handle(IPC.updateCheck, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed')
    return checkForUpdate()
  })

  ipcMain.handle(IPC.updateInstall, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed')
    // Never restart from under a running game.
    return session.current().phase === 'idle' ? installUpdate() : false
  })

  ipcMain.handle(IPC.openExternal, async (event, url: unknown) => {
    if (!fromApp(event) || typeof url !== 'string') return false
    return openExternalSafe(url)
  })

  ipcMain.handle(IPC.gameVersions, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed')
    return listVersions()
  })

  ipcMain.handle(IPC.gameState, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed')
    return session.current()
  })

  ipcMain.handle(IPC.gamePlay, (event, raw: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed')
    const request = parsePlayRequest(raw)
    if (!request) throw new Error('Invalid play request')
    // Runs in the background; progress and errors arrive as state events.
    // The active Microsoft account; the dev offline account only exists in offline builds.
    void session.play(request, async () => (devOfflineForced() ? devOfflineAccount() : null) ?? (await accounts.forLaunch()) ?? devOfflineAccount())
  })

  ipcMain.handle(IPC.gameStop, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed')
    session.stop()
  })

  ipcMain.handle(IPC.kairoStatus, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed')
    return kairoStatus()
  })

  ipcMain.handle(IPC.kairoSetKeepUpdated, (event, id: unknown, on: unknown) => {
    if (!fromApp(event) || typeof id !== 'string' || !/^[0-9a-f]{12}$/.test(id) || typeof on !== 'boolean') throw new Error('Not allowed')
    return setKairoKeepUpdated(id, on)
  })

  ipcMain.handle(IPC.authState, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed')
    return accounts.state()
  })

  ipcMain.handle(IPC.authSignIn, async (event): Promise<SignInResult> => {
    if (!fromApp(event)) throw new Error('Not allowed')
    try {
      const { account, state } = await accounts.add()
      return { ok: true, account, state }
    } catch (error) {
      return { ok: false, error: describeAuthError(error) }
    }
  })

  ipcMain.handle(IPC.authCancel, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed')
    accounts.cancel()
  })

  ipcMain.handle(IPC.authSwitch, (event, uuid: unknown) => {
    if (!fromApp(event) || typeof uuid !== 'string' || !/^[0-9a-f]{32}$/.test(uuid)) throw new Error('Not allowed')
    return accounts.switchTo(uuid)
  })

  ipcMain.handle(IPC.authSignOut, async (event, uuid: unknown) => {
    if (!fromApp(event) || typeof uuid !== 'string' || !/^[0-9a-f]{32}$/.test(uuid)) throw new Error('Not allowed')
    const state = await accounts.signOut(uuid)
    // Its own picture goes with it.
    await removeBackground(`account:${uuid}`).catch(() => undefined)
    return state
  })

  ipcMain.handle(IPC.authRefresh, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed')
    return accounts.refreshProfiles()
  })

  ipcMain.handle(IPC.loaderVersions, (event, loader: unknown) => {
    if (!fromApp(event) || !isLoader(loader)) throw new Error('Not allowed')
    return loaderVersions(loader)
  })

  ipcMain.handle(IPC.loaderExtras, (event, loader: unknown, mc: unknown) => {
    if (!fromApp(event) || !isLoader(loader) || !isMc(mc)) throw new Error('Not allowed')
    return availableExtras(loader, mc)
  })

  ipcMain.handle(IPC.loaderOpenDownloadPage, (event, loader: unknown, mc: unknown) => {
    if (!fromApp(event) || (loader !== 'forge' && loader !== 'optifine') || !isMc(mc)) throw new Error('Not allowed')
    return openDownloadPage(loader, mc)
  })

  // Once per start, and every caller waits for it (two lists at once must not skip it).
  let adopting: Promise<void> | null = null
  ipcMain.handle(IPC.installsList, async (event) => {
    if (!fromApp(event)) throw new Error('Not allowed')
    adopting ??= (async () => {
      await adoptKairoInstalls().catch(() => undefined)
      await adoptVanillaFolders().catch(() => undefined)
    })()
    await adopting
    return (await listCustom()).map(toInfo)
  })

  ipcMain.handle(IPC.installsCreate, (event, raw: unknown) => {
    if (!fromApp(event) || !raw || typeof raw !== 'object') throw new Error('Not allowed')
    const r = raw as Record<string, unknown>
    const extras = Array.isArray(r['extras']) ? r['extras'].filter((x): x is string => typeof x === 'string').slice(0, 8) : []
    const kind = r['loader']
    const known = isLoader(kind) || kind === 'vanilla' || kind === 'kairo' || kind === 'void'
    const name = typeof r['name'] === 'string' && r['name'].length <= 60 ? r['name'] : undefined
    if (!known || !isMc(r['mc'])) throw new Error('Not allowed')
    return createCustom({ loader: kind, mc: r['mc'], extras, name }, BrowserWindow.fromWebContents(event.sender))
  })

  ipcMain.handle(IPC.installsImportModpack, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed')
    return importModpack(BrowserWindow.fromWebContents(event.sender))
  })

  const isId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{12}$/.test(v)
  const isRef = isId
  const busy = { ok: false as const, error: { title: 'Minecraft is running', message: 'Close the game first, then try again.' } }
  const idle = () => session.current().phase === 'idle'

  ipcMain.handle(IPC.installsRename, (event, id: unknown, name: unknown) => {
    if (!fromApp(event) || !isId(id) || typeof name !== 'string' || name.length > 200) throw new Error('Not allowed')
    return renameInstall(id, name)
  })

  ipcMain.handle(IPC.installsDuplicate, (event, id: unknown) => {
    if (!fromApp(event) || !isId(id)) throw new Error('Not allowed')
    return idle() ? duplicateInstall(id) : busy
  })

  ipcMain.handle(IPC.installsCopyKairo, (event, id: unknown, mc: unknown, worlds: unknown) => {
    if (!fromApp(event) || !isId(id) || !isMc(mc) || typeof worlds !== 'boolean') throw new Error('Not allowed')
    return idle() ? copyKairoInstall(id, mc, worlds) : busy
  })

  ipcMain.handle(IPC.installsSetLook, (event, id: unknown, look: unknown) => {
    if (!fromApp(event) || !isId(id) || (look !== null && !isLook(look))) throw new Error('Not allowed')
    return setInstallLook(id, look)
  })

  ipcMain.handle(IPC.installsDelete, (event, id: unknown) => {
    if (!fromApp(event) || !isId(id)) throw new Error('Not allowed')
    return idle() ? deleteInstall(id) : busy
  })

  ipcMain.handle(IPC.installsChangeVersion, (event, id: unknown, mc: unknown) => {
    if (!fromApp(event) || !isId(id) || !isMc(mc)) throw new Error('Not allowed')
    return idle() ? changeVersion(id, mc) : busy
  })

  ipcMain.handle(IPC.installsOpenFolder, (event, ref: unknown) => {
    if (!fromApp(event) || !isRef(ref)) throw new Error('Not allowed')
    return openInstallFolder(ref)
  })

  ipcMain.handle(IPC.gameLogs, async (event, ref: unknown) => {
    if (!fromApp(event) || !isRef(ref)) throw new Error('Not allowed')
    const dir = await refDir(ref)
    return dir ? session.logsFor(dir, await sharedGameDir(ref)) : { lines: [], live: false }
  })

  ipcMain.handle(IPC.gameOpenCrashReport, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed')
    return session.openCrashReport()
  })

  ipcMain.handle(IPC.settingsGet, (event) => {
    if (!fromApp(event)) throw new Error('Not allowed')
    return loadSettings()
  })

  ipcMain.handle(IPC.settingsSet, (event, raw: unknown) => {
    if (!fromApp(event)) throw new Error('Not allowed')
    return saveSettings(raw)
  })

  ipcMain.handle(IPC.settingsPickJava, async (event) => {
    if (!fromApp(event)) throw new Error('Not allowed')
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: 'Choose the java program to run Minecraft with',
      properties: ['openFile' as const],
      filters: process.platform === 'win32' ? [{ name: 'Java', extensions: ['exe'] }] : []
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    const picked = result.canceled ? null : result.filePaths[0]
    if (!picked) return null
    try {
      return await checkCustomJava(picked)
    } catch {
      return null
    }
  })
}
