import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import {
  IPC,
  type AccountsState,
  type AddonChoice,
  type AddonsResult,
  type AddonsState,
  type BackgroundFiles,
  type BackgroundResult,
  type BackgroundSlot,
  type LauncherSettings,
  type InstallLook,
  type LibraryResult,
  type LogView,
  type ModCheck,
  type ModSearchResult,
  type ModSort,
  type ModsResult,
  type UpdateState,
  type CreateCustomRequest,
  type CreateResult,
  type CustomInstallInfo,
  type CustomLoader,
  type ExtraInfo,
  type LoaderVersions,
  type SignInResult,
  type AppInfo,
  type GameState,
  type KairoApi,
  type KairoEdition,
  type KairoStatus,
  type PlayRequest,
  type VersionList
} from '../shared/api'

// Typed wrappers only. The page never gets ipcRenderer itself.
const api: KairoApi = {
  window: {
    minimize: () => ipcRenderer.send(IPC.windowMinimize),
    close: () => ipcRenderer.send(IPC.windowClose)
  },
  app: {
    info: () => ipcRenderer.invoke(IPC.appInfo) as Promise<AppInfo>,
    openExternal: (url: string) => ipcRenderer.invoke(IPC.openExternal, String(url)) as Promise<boolean>,
    update: {
      state: () => ipcRenderer.invoke(IPC.updateState) as Promise<UpdateState>,
      check: () => ipcRenderer.invoke(IPC.updateCheck) as Promise<UpdateState>,
      install: () => ipcRenderer.invoke(IPC.updateInstall) as Promise<boolean>,
      onState: (listener: (state: UpdateState) => void) => {
        const handler = (_event: IpcRendererEvent, state: UpdateState) => listener(state)
        ipcRenderer.on(IPC.updateChanged, handler)
        return () => {
          ipcRenderer.removeListener(IPC.updateChanged, handler)
        }
      }
    }
  },
  game: {
    versions: () => ipcRenderer.invoke(IPC.gameVersions) as Promise<VersionList>,
    play: (request: PlayRequest) => ipcRenderer.invoke(IPC.gamePlay, request) as Promise<void>,
    stop: () => ipcRenderer.invoke(IPC.gameStop) as Promise<void>,
    state: () => ipcRenderer.invoke(IPC.gameState) as Promise<GameState>,
    onState: (listener: (state: GameState) => void) => {
      // Pass on the data only, never the IPC event object.
      const handler = (_event: IpcRendererEvent, state: GameState) => listener(state)
      ipcRenderer.on(IPC.gameStateChanged, handler)
      return () => {
        ipcRenderer.removeListener(IPC.gameStateChanged, handler)
      }
    },
    logs: (ref: string) => ipcRenderer.invoke(IPC.gameLogs, String(ref)) as Promise<LogView>,
    openCrashReport: () => ipcRenderer.invoke(IPC.gameOpenCrashReport) as Promise<void>
  },
  loaders: {
    versions: (loader: CustomLoader) => ipcRenderer.invoke(IPC.loaderVersions, loader) as Promise<LoaderVersions>,
    extras: (loader: CustomLoader, mc: string) => ipcRenderer.invoke(IPC.loaderExtras, loader, String(mc)) as Promise<ExtraInfo[]>,
    openDownloadPage: (loader: 'forge' | 'optifine', mc: string) => ipcRenderer.invoke(IPC.loaderOpenDownloadPage, loader, String(mc)) as Promise<void>
  },
  installs: {
    list: () => ipcRenderer.invoke(IPC.installsList) as Promise<CustomInstallInfo[]>,
    create: (request: CreateCustomRequest) => ipcRenderer.invoke(IPC.installsCreate, request) as Promise<CreateResult>,
    importModpack: () => ipcRenderer.invoke(IPC.installsImportModpack) as Promise<CreateResult>,
    rename: (id: string, name: string) => ipcRenderer.invoke(IPC.installsRename, String(id), String(name)) as Promise<LibraryResult>,
    duplicate: (id: string) => ipcRenderer.invoke(IPC.installsDuplicate, String(id)) as Promise<LibraryResult>,
    copyKairo: (id: string, mc: string, worlds: boolean) =>
      ipcRenderer.invoke(IPC.installsCopyKairo, String(id), String(mc), worlds === true) as Promise<LibraryResult>,
    setLook: (id: string, look: InstallLook | null) =>
      ipcRenderer.invoke(IPC.installsSetLook, String(id), look ? { accent: String(look.accent), rounding: String(look.rounding) } : null) as Promise<LibraryResult>,
    remove: (id: string) =>
      ipcRenderer.invoke(IPC.installsDelete, String(id)) as Promise<{ ok: true } | { ok: false; error: { title: string; message: string } }>,
    changeVersion: (id: string, mc: string) => ipcRenderer.invoke(IPC.installsChangeVersion, String(id), String(mc)) as Promise<LibraryResult>,
    openFolder: (ref: string) => ipcRenderer.invoke(IPC.installsOpenFolder, String(ref)) as Promise<void>
  },
  mods: {
    list: (id: string) => ipcRenderer.invoke(IPC.modsList, String(id)) as Promise<ModsResult>,
    search: (id: string, query: string, offset: number, sort: ModSort) =>
      ipcRenderer.invoke(IPC.modsSearch, String(id), String(query), Number(offset), String(sort)) as Promise<ModSearchResult>,
    check: (id: string, projectId: string) => ipcRenderer.invoke(IPC.modsCheck, String(id), String(projectId)) as Promise<ModCheck>,
    install: (id: string, projectIds: string[]) =>
      ipcRenderer.invoke(IPC.modsInstall, String(id), Array.isArray(projectIds) ? projectIds.map(String) : []) as Promise<ModsResult>,
    setEnabled: (id: string, file: string, enabled: boolean) =>
      ipcRenderer.invoke(IPC.modsSetEnabled, String(id), String(file), Boolean(enabled)) as Promise<ModsResult>,
    remove: (id: string, file: string) => ipcRenderer.invoke(IPC.modsRemove, String(id), String(file)) as Promise<ModsResult>
  },
  addons: {
    state: (fresh?: boolean) => ipcRenderer.invoke(IPC.addonsState, Boolean(fresh)) as Promise<AddonsState>,
    install: (id: string) => ipcRenderer.invoke(IPC.addonsInstall, String(id)) as Promise<AddonsResult>,
    uninstall: (id: string) => ipcRenderer.invoke(IPC.addonsUninstall, String(id)) as Promise<AddonsResult>,
    setChoice: (id: string, choice: AddonChoice, keep?: 'this' | 'other') =>
      ipcRenderer.invoke(IPC.addonsSetChoice, String(id), String(choice), keep === 'this' || keep === 'other' ? keep : null) as Promise<AddonsResult>
  },
  background: {
    files: () => ipcRenderer.invoke(IPC.backgroundFiles) as Promise<BackgroundFiles>,
    pick: (slot: BackgroundSlot) => ipcRenderer.invoke(IPC.backgroundPick, String(slot)) as Promise<BackgroundResult>,
    importBytes: (slot: BackgroundSlot, bytes: Uint8Array) =>
      ipcRenderer.invoke(IPC.backgroundImport, String(slot), bytes instanceof Uint8Array ? bytes : new Uint8Array(0)) as Promise<BackgroundResult>,
    remove: (slot: BackgroundSlot) => ipcRenderer.invoke(IPC.backgroundRemove, String(slot)) as Promise<BackgroundFiles>
  },
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet) as Promise<LauncherSettings>,
    set: (settings: LauncherSettings) => ipcRenderer.invoke(IPC.settingsSet, settings) as Promise<LauncherSettings>,
    pickJava: () => ipcRenderer.invoke(IPC.settingsPickJava) as Promise<string | null>
  },
  auth: {
    state: () => ipcRenderer.invoke(IPC.authState) as Promise<AccountsState>,
    signIn: () => ipcRenderer.invoke(IPC.authSignIn) as Promise<SignInResult>,
    cancel: () => ipcRenderer.invoke(IPC.authCancel) as Promise<void>,
    switchTo: (uuid: string) => ipcRenderer.invoke(IPC.authSwitch, String(uuid)) as Promise<AccountsState>,
    signOut: (uuid: string) => ipcRenderer.invoke(IPC.authSignOut, String(uuid)) as Promise<AccountsState>,
    refresh: () => ipcRenderer.invoke(IPC.authRefresh) as Promise<AccountsState>
  },
  kairo: {
    status: () => ipcRenderer.invoke(IPC.kairoStatus) as Promise<KairoStatus>,
    setKeepUpdated: (installId: string, on: boolean) =>
      ipcRenderer.invoke(IPC.kairoSetKeepUpdated, String(installId), Boolean(on)) as Promise<LibraryResult>
  }
}

contextBridge.exposeInMainWorld('kairo', api)
