import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  net,
  screen,
  session,
  shell,
  webFrameMain,
} from "electron"
import { existsSync } from "node:fs"
import { lstat, readFile } from "node:fs/promises"
import { isAbsolute, join, resolve } from "node:path"
import { randomUUID } from "node:crypto"
import { DEFAULT_GARDEN_PATH, IPC_CHANNELS } from "../shared/contracts"
import { appUpdateStatusSchema, DEFAULT_APP_PREFERENCES } from "../shared/appSettings"
import { isNativeBlogFramework } from "../shared/appearance"
import { WORDPRESS_REQUEST } from "../shared/wordpress"
import { createWordPressService } from "./services/wordpress"
import { createLocalBlogProject } from "./services/localBlogCreation"
import { createAppPreferencesStore } from "./services/appPreferences"
import { createAppUpdates } from "./services/appUpdates"
import { systemCommandRunner } from "./lib/commandRunner"
import { windowBoundsForWorkArea } from "./lib/windowBounds"
import { registerAppSettingsIpc, registerBlogManagementIpc, registerLifecycleIpc, registerPublisherIpc } from "./ipc"
import {
  createBlogManagementAdapter,
  createBlogRuntime,
  createE2eMarkerRecorder,
  createRelaunchScheduler,
  resolveBlogRegistryFile,
  resolveE2eCloneSource,
  runBlogManagementShutdown,
} from "./blogRuntime"
import {
  canRestorePublisherRuntime,
  createE2ePreviewService,
  createPublisherCloseCoordinator,
  createPublisherRuntimeShutdown,
  createPublisherServices,
  type PreviewServicePort,
  type PublisherRuntimeServices,
} from "./publisherServices"
import {
  configureTrustedRendererNavigation,
  createRendererTrustPolicy,
  isTrustedRendererSender,
  trustedRendererArgument,
  type RendererTrustPolicy,
} from "./rendererTrust"
import { createProductionPreviewManager } from "./services/previewRuntime"
import { inspectBlogFramework } from "./services/blogFramework"
import { createNativePreviewManager } from "./services/nativePreview"
import { createElectronTrashAdapter } from "./services/trash"
import {
  createSystemBoundedCommandRunner,
  createProductionPublisher,
  createPublisherForTest,
  type PublishProgressEvent,
} from "./services/publish"
import type {
  PreviewRevealRequest,
  PreviewRevealResult,
  PublishProgress,
} from "../shared/contracts"
import { resolveMainRuntimeFiles } from "./mainRuntime"
import { createBlogRegistry } from "./services/blogRegistry"
import { createBlogAddressResolver } from "./services/blogAddresses"
import { inspectBlogAvailability } from "./services/blogAvailability"
import {
  createBlogImportService,
  inspectBlogCandidate,
  type BlogImportService,
} from "./services/blogImport"
import { createElectronImageLibraryAdapter } from "./services/imageLibraryElectron"
import {
  createAppearanceAssetPicker,
  createAppearanceDecodeSemaphore,
  type AppearanceAssetPicker,
} from "./services/appearance/appearanceAssets"
import { createPublishBranchRepair } from "./services/publishBranchRepair"
import { revealSelectionInPreviewFrames } from "./previewFrameNavigation"
import {
  type AppearancePreviewFramePort,
  type AppearanceFrameClearRequest,
  type AppearanceFramePreviewRequest,
} from "./previewAppearance"
import { createAppearancePreviewController } from "./appearancePreviewController"
import {
  createAppearancePreviewWindowRuntimeManager,
  forwardAppearancePreviewNavigation,
} from "./appearancePreviewWindowRuntime"

let mainWindow: BrowserWindow | undefined
let mainWindowTrust: RendererTrustPolicy | undefined
let unregisterIpc: (() => void) | undefined
let unregisterBlogIpc: (() => void) | undefined
let unregisterLifecycleIpc: (() => void) | undefined
let prepareBlogManagementShutdown: (() => Promise<void>) | undefined
let restoreBlogManagementAfterFailedShutdown: (() => void) | undefined
let previewManager: (PreviewServicePort & { dispose(): Promise<void> }) | undefined
let publisherServices: PublisherRuntimeServices | undefined
let installAfterSafeQuit: (() => void) | undefined

const appearanceDecodeSemaphore = createAppearanceDecodeSemaphore()

export function createProductionAppearanceAssetPicker(): AppearanceAssetPicker {
  return createAppearanceAssetPicker<BrowserWindow>({
    getWindow: () => mainWindow,
    showOpenDialog: (window, options) => dialog.showOpenDialog(window, options),
    createImageFromBuffer: (bytes) => nativeImage.createFromBuffer(bytes),
    decodeSemaphore: appearanceDecodeSemaphore,
  })
}

async function revealSelectionInCurrentPreview(
  request: PreviewRevealRequest,
): Promise<PreviewRevealResult> {
  const window = mainWindow
  if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return "not-ready"
  return revealSelectionInPreviewFrames([...window.webContents.mainFrame.framesInSubtree], request)
}

function appearanceFrames(window = mainWindow): readonly AppearancePreviewFramePort[] {
  if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return []
  return [...window.webContents.mainFrame.framesInSubtree].map((frame) => ({
    get frameTreeNodeId() {
      return frame.frameTreeNodeId
    },
    get detached() {
      return frame.detached
    },
    get url() {
      return frame.url
    },
    executeJavaScript: (source, userGesture) => frame.executeJavaScript(source, userGesture),
  }))
}

function installAppearancePreviewNavigation(
  window: BrowserWindow,
  controller: ReturnType<typeof createAppearancePreviewController>,
): () => void {
  const contents = window.webContents
  const forward = (frameProcessId: number, frameRoutingId: number, url?: string): void => {
    void forwardAppearancePreviewNavigation({
      findFrame: () => webFrameMain.fromId(frameProcessId, frameRoutingId) ?? undefined,
      controller,
      url,
      onError: (error) => console.error("Appearance preview navigation failed.", error),
    })
  }
  const didFrameFinishLoad = (
    _event: Electron.Event,
    isMainFrame: boolean,
    frameProcessId: number,
    frameRoutingId: number,
  ): void => {
    if (!isMainFrame) forward(frameProcessId, frameRoutingId)
  }
  const didNavigateInPage = (
    _event: Electron.Event,
    url: string,
    isMainFrame: boolean,
    frameProcessId: number,
    frameRoutingId: number,
  ): void => {
    if (!isMainFrame) forward(frameProcessId, frameRoutingId, url)
  }
  contents.on("did-frame-finish-load", didFrameFinishLoad)
  contents.on("did-navigate-in-page", didNavigateInPage)
  let removed = false
  return () => {
    if (removed) return
    removed = true
    if (contents.isDestroyed()) return
    contents.off("did-frame-finish-load", didFrameFinishLoad)
    contents.off("did-navigate-in-page", didNavigateInPage)
  }
}

const appearancePreviewWindowRuntime = createAppearancePreviewWindowRuntimeManager<BrowserWindow>({
  createController: (window) =>
    createAppearancePreviewController({ frames: () => appearanceFrames(window) }),
  installNavigation: installAppearancePreviewNavigation,
  isWindowUsable: (window) => !window.isDestroyed() && !window.webContents.isDestroyed(),
  onError: (error) => console.error("Previous appearance preview cleanup failed.", error),
})

export function previewAppearance(request: AppearanceFramePreviewRequest): Promise<boolean> {
  return appearancePreviewWindowRuntime.install(request)
}

export function clearAppearancePreview(request: AppearanceFrameClearRequest): Promise<boolean> {
  return appearancePreviewWindowRuntime.remove(request)
}

const runtimeShutdown = createPublisherRuntimeShutdown({
  getServices: () => publisherServices,
  getPreview: () => previewManager,
  getUnregister: () => unregisterIpc,
  preflight: async (markRestoreUnsafe) => {
    try {
      await publisherServices?.assertSwitchSafe()
    } catch (error) {
      if (!canRestorePublisherRuntime(error)) markRestoreUnsafe()
      throw error
    }
  },
})

let pendingClose:
  | {
      readonly requestId: string
      readonly promise: Promise<boolean>
      readonly finish: (success: boolean) => void
    }
  | undefined

function requestRendererFlush(): Promise<boolean> {
  if (pendingClose) return pendingClose.promise
  const window = mainWindow
  const trust = mainWindowTrust
  if (
    !window ||
    !trust ||
    window.isDestroyed() ||
    window.webContents.isDestroyed() ||
    !trust.isTrustedUrl(window.webContents.getURL())
  )
    return Promise.resolve(false)
  const requestId = randomUUID()
  let finish!: (success: boolean) => void
  const promise = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 10_000)
    finish = (success) => {
      clearTimeout(timer)
      resolve(success)
    }
  }).finally(() => {
    if (pendingClose?.requestId === requestId) pendingClose = undefined
  })
  pendingClose = { requestId, promise, finish }
  window.webContents.send(IPC_CHANNELS.events.beforeClose, { requestId })
  return promise
}

const closeCoordinator = createPublisherCloseCoordinator({
  requestRendererFlush,
  cleanup: () =>
    runBlogManagementShutdown({
      prepare: async () => prepareBlogManagementShutdown?.(),
      cleanup: async (markRestoreUnsafe) => {
        const manager = previewManager
        const unregister = unregisterIpc
        if (manager === undefined) {
          await appearancePreviewWindowRuntime.disposeCurrent()
          unregister?.()
          unregisterIpc = undefined
          unregisterBlogIpc?.()
          unregisterBlogIpc = undefined
          unregisterLifecycleIpc?.()
          unregisterLifecycleIpc = undefined
          return
        }
        let irreversibleCleanupStarted = false
        try {
          await runtimeShutdown(() => {
            irreversibleCleanupStarted = true
            markRestoreUnsafe()
          })
        } finally {
          if (irreversibleCleanupStarted) await appearancePreviewWindowRuntime.disposeCurrent()
        }
        unregisterIpc = undefined
        previewManager = undefined
        publisherServices = undefined
        unregisterBlogIpc?.()
        unregisterBlogIpc = undefined
        unregisterLifecycleIpc?.()
        unregisterLifecycleIpc = undefined
      },
      restore: () => restoreBlogManagementAfterFailedShutdown?.(),
    }),
  allowQuit: () => {
    const install = installAfterSafeQuit
    installAfterSafeQuit = undefined
    if (install) install()
    else app.quit()
  },
  allowClose: () => mainWindow?.close(),
  reportFailure: (message) => {
    installAfterSafeQuit = undefined
    console.error(message)
    let window = mainWindow
    if ((!window || window.isDestroyed() || window.webContents.isDestroyed()) && app.isReady())
      window = createWindow()
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return
    if (window.webContents.isLoading()) {
      window.webContents.once("did-finish-load", () => {
        if (!window?.isDestroyed())
          window?.webContents.send(IPC_CHANNELS.events.closeBlocked, { message })
      })
    } else window.webContents.send(IPC_CHANNELS.events.closeBlocked, { message })
  },
})

async function isTracked(workspace: string, path: string): Promise<boolean> {
  const result = await systemCommandRunner.run({
    executable: "git",
    args: ["ls-files", "--error-unmatch", "--", path],
    cwd: workspace,
  })
  if (result.exitCode === 0) return true
  if (result.exitCode === 1) return false
  throw new Error("Git tracking state is unavailable")
}

function createWindow(): BrowserWindow {
  const { rendererFile, preloadFile } = resolveMainRuntimeFiles(import.meta.url)
  const trust = createRendererTrustPolicy(rendererFile, process.env.ELECTRON_RENDERER_URL)
  const window = new BrowserWindow({
    ...windowBoundsForWorkArea(screen.getPrimaryDisplay().workAreaSize),
    center: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: preloadFile,
      additionalArguments: [trustedRendererArgument(trust.trustedUrl)],
    },
  })
  mainWindow = window
  mainWindowTrust = trust
  const appearanceRuntime = appearancePreviewWindowRuntime.activate(window)

  configureTrustedRendererNavigation(window.webContents, trust)
  window.on("close", (event) => {
    void closeCoordinator.beforeWindowClose(event)
  })
  window.once("closed", () => {
    void appearancePreviewWindowRuntime
      .dispose(appearanceRuntime)
      .catch((error: unknown) => console.error("Appearance preview window cleanup failed.", error))
    if (mainWindow === window) {
      mainWindow = undefined
      mainWindowTrust = undefined
    }
  })

  if (trust.target.kind === "url") {
    void window.loadURL(trust.target.value)
  } else {
    void window.loadFile(trust.target.value)
  }
  return window
}

function mapPublishProgress(progress: PublishProgressEvent): PublishProgress | undefined {
  if (progress.phase === "complete") return undefined
  const phase: PublishProgress["phase"] =
    progress.phase === "update-local-ref"
      ? "committing"
      : progress.phase === "push" || progress.phase === "cleanup"
        ? "pushing"
        : "validating"
  return { phase, message: progress.message }
}

app.whenReady().then(async () => {
  const e2e = !app.isPackaged && process.env.GARDEN_PUBLISHER_E2E === "1"
  const requestedWorkspace = process.env.GARDEN_PUBLISHER_E2E_WORKSPACE
  const legacyWorkspace =
    e2e && requestedWorkspace && isAbsolute(requestedWorkspace)
      ? resolve(requestedWorkspace)
      : DEFAULT_GARDEN_PATH
  const e2eRuntimeRoot = process.env.GARDEN_PUBLISHER_E2E_RUNTIME
  const runtimePath =
    e2e && e2eRuntimeRoot
      ? join(resolve(e2eRuntimeRoot), "node.exe")
      : app.isPackaged
        ? join(process.resourcesPath, "node", "node.exe")
        : join(app.getAppPath(), "vendor", "node", "node.exe")
  const npmCliPath =
    e2e && e2eRuntimeRoot
      ? join(resolve(e2eRuntimeRoot), "node_modules", "npm", "bin", "npm-cli.js")
      : app.isPackaged
        ? join(process.resourcesPath, "node", "node_modules", "npm", "bin", "npm-cli.js")
        : join(app.getAppPath(), "vendor", "node", "node_modules", "npm", "bin", "npm-cli.js")
  const bundledRuntime =
    app.isPackaged || (existsSync(runtimePath) && existsSync(npmCliPath))
      ? { nodePath: runtimePath, npmCliPath }
      : undefined
  const registry = createBlogRegistry({
    file: resolveBlogRegistryFile({
      isPackaged: app.isPackaged,
      e2e,
      userDataPath: app.getPath("userData"),
      override: process.env.GARDEN_PUBLISHER_E2E_REGISTRY,
    }),
    legacyPath: legacyWorkspace,
  })
  const importRunner = createSystemBoundedCommandRunner()
  const addresses = createBlogAddressResolver({
    runGit: async (workspace) => {
      const metadata = await lstat(join(workspace, ".git")).catch(() => undefined)
      if (!metadata || metadata.isSymbolicLink() || (!metadata.isDirectory() && !metadata.isFile())) {
        return { exitCode: 1, stdout: "", stderr: "" }
      }
      return importRunner.run({
        executable: "git",
        args: ["remote", "get-url", "origin"],
        cwd: workspace,
      })
    },
    readText: (file) => readFile(file, "utf8"),
  })
  const scheduleRelaunch = createRelaunchScheduler({
    isPackaged: app.isPackaged,
    e2e,
    marker: process.env.GARDEN_PUBLISHER_E2E_RELAUNCH_MARKER,
    relaunch: () => app.relaunch(),
  })
  const recordCloneValidation = createE2eMarkerRecorder({
    isPackaged: app.isPackaged,
    e2e,
    marker: process.env.GARDEN_PUBLISHER_E2E_VALIDATION_MARKER,
    value: "validated",
  })
  let importer!: BlogImportService
  let blogManagement!: ReturnType<typeof createBlogManagementAdapter>
  const blogRuntime = createBlogRuntime({
    registry,
    inspectAvailability: inspectBlogAvailability,
    assertIdle: async () => {
      await blogManagement.prepareForShutdown()
      try {
        await publisherServices?.assertSwitchSafe()
      } catch (error) {
        if (canRestorePublisherRuntime(error)) blogManagement.restoreAfterFailedShutdown()
        throw error
      }
    },
    dispose: async () => {
      await blogManagement.prepareForShutdown()
      const manager = previewManager
      if (!manager) {
        await appearancePreviewWindowRuntime.disposeCurrent()
        return
      }
      try {
        await runtimeShutdown(undefined, true)
      } finally {
        await appearancePreviewWindowRuntime.disposeCurrent()
      }
      unregisterIpc = undefined
      previewManager = undefined
      publisherServices = undefined
    },
    relaunch: scheduleRelaunch,
    quit: () => app.quit(),
  })
  blogManagement = createBlogManagementAdapter({
    registry,
    addresses,
    openExternal: async (url) => {
      await shell.openExternal(url)
    },
    importer: () => importer,
    inspect: (path) => inspectBlogCandidate(path, { runner: importRunner }),
    inspectAvailability: inspectBlogAvailability,
    createLocalProject: (request, parent) => createLocalBlogProject(request, {
      parent,
      quartzTemplate: app.isPackaged
        ? join(process.resourcesPath, "templates", "quartz")
        : resolve(app.getAppPath(), "../.."),
    }),
    chooseDirectory: async () => {
      const e2eSelection = resolveE2eCloneSource({
        isPackaged: app.isPackaged,
        e2e,
        override: process.env.GARDEN_PUBLISHER_E2E_CHOOSE_LOCAL,
      })
      if (e2eSelection) return e2eSelection
      const selection = await dialog.showOpenDialog({ properties: ["openDirectory"] })
      return selection.canceled ? undefined : selection.filePaths[0]
    },
    openFolder: async (path) => {
      const error = await shell.openPath(path)
      if (error) throw new Error("The blog folder could not be opened.")
    },
    switchTo: (request) => blogRuntime.switchTo(request),
  })
  prepareBlogManagementShutdown = blogManagement.prepareForShutdown
  restoreBlogManagementAfterFailedShutdown = blogManagement.restoreAfterFailedShutdown
  importer = createBlogImportService({
    gitExecutable: "git",
    nodePath: runtimePath,
    npmCliPath,
    runner: importRunner,
    inspect: inspectBlogCandidate,
    onProgress: blogManagement.emitProgress,
    cloneSource: () =>
      resolveE2eCloneSource({
        isPackaged: app.isPackaged,
        e2e,
        override: process.env.GARDEN_PUBLISHER_E2E_CLONE_SOURCE,
      }),
    afterValidation: recordCloneValidation,
  })
  const isTrustedSender = (event: unknown): boolean => {
    const window = mainWindow
    const trust = mainWindowTrust
    if (window === undefined || trust === undefined) return false
    return isTrustedRendererSender(event as Electron.IpcMainInvokeEvent, window, trust)
  }
  const eventTargets = () => {
    const window = mainWindow
    const trust = mainWindowTrust
    return window === undefined ||
      trust === undefined ||
      window.isDestroyed() ||
      !trust.isTrustedUrl(window.webContents.getURL())
      ? []
      : [window.webContents]
  }
  const preferences = createAppPreferencesStore(join(app.getPath("userData"), "app-preferences.json"))
  const updates = createAppUpdates({
    enabled: app.isPackaged && process.platform === "win32",
    currentVersion: app.getVersion(),
    onCheckedAt: (checkedAt) => preferences.markChecked(checkedAt).catch(() => undefined),
    onInstallFailure: () => {
      // The close coordinator has already saved the editor and disposed the blog runtime.
      app.relaunch()
      app.quit()
    },
    onStatus: (status) => {
      const validated = appUpdateStatusSchema.safeParse(status)
      if (!validated.success) return
      if (status.state === "available" || status.state === "current" || status.state === "no-release") {
        void preferences.setPendingUpdate(status.state === "available").catch(() => undefined)
      }
      for (const target of eventTargets()) {
        try {
          target.send(IPC_CHANNELS.events.appUpdateStatus, validated.data)
        } catch {
          // The renderer can close between the trust check and delivery.
        }
      }
    },
  })
  const stored: Awaited<ReturnType<typeof preferences.load>> = await preferences.load()
    .catch(() => ({ preferences: DEFAULT_APP_PREFERENCES }))
  updates.applyPreferences(stored.preferences, stored.checkedAt, stored.pendingUpdate)
  const unregisterSettings = registerAppSettingsIpc({
    ipcMain,
    isTrustedSender,
    services: {
      read: async () => ({ preferences: (await preferences.load()).preferences, update: updates.status() }),
      save: async (next) => {
        const saved = await preferences.save(next)
        updates.applyPreferences(saved.preferences, saved.checkedAt)
        return saved.preferences
      },
      checkUpdate: () => updates.check(),
      downloadUpdate: () => updates.download(),
      installUpdate: () => {
        if (!updates.canInstall()) {
          throw { code: "SERVICE_UNAVAILABLE", message: "The update package is not ready." }
        }
        if (installAfterSafeQuit) return
        installAfterSafeQuit = () => updates.install()
        setImmediate(() => app.quit())
      },
    },
  })
  app.once("will-quit", () => {
    unregisterSettings()
    updates.dispose()
  })
  const wordpress = createWordPressService()
  ipcMain.handle(WORDPRESS_REQUEST, async (event, request: unknown) => {
    if (!isTrustedSender(event)) {
      return { ok: false, error: { code: "INVALID_INPUT", message: "请求来源无效。" } }
    }
    try {
      return { ok: true, value: await wordpress(request as Parameters<typeof wordpress>[0]) }
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 400) : "WordPress 操作失败。"
      return { ok: false, error: { code: "SERVICE_UNAVAILABLE", message } }
    }
  })
  unregisterBlogIpc = registerBlogManagementIpc({
    ipcMain,
    services: blogManagement.services,
    isTrustedSender,
    eventTargets,
  })
  unregisterLifecycleIpc = registerLifecycleIpc({
    ipcMain,
    isTrustedSender,
    acknowledgeClose: ({ requestId, success }) => {
      if (pendingClose?.requestId === requestId) pendingClose.finish(success)
    },
  })
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })

  let workspace: string
  try {
    workspace = (await blogRuntime.active()).canonicalPath
  } catch {
    console.error("The active blog workspace is unavailable; opening blog recovery.")
    createWindow()
    return
  }

  try {
    // Keep the default E2E stub unless this one workflow explicitly proves the production manager.
    const e2eRealPreview = e2e && process.env.GARDEN_PUBLISHER_E2E_REAL_PREVIEW === "1"
    const { framework } = await inspectBlogFramework(workspace)
    const nativeFramework = isNativeBlogFramework(framework) ? framework : undefined
    const nativePreview = nativeFramework && createNativePreviewManager({
      framework: nativeFramework,
      nodeExecutable: runtimePath,
    })
    previewManager = nativePreview ||
      (e2e && !e2eRealPreview
        ? createE2ePreviewService()
        : createProductionPreviewManager(runtimePath))
    if (e2eRealPreview) {
      const transitions: {
        state: string
        generation: number
        port?: number
        url?: string
      }[] = []
      ;(
        globalThis as typeof globalThis & {
          __GARDEN_PUBLISHER_E2E_REAL_PREVIEW_STATES__?: readonly {
            readonly state: string
            readonly generation: number
            readonly port?: number
            readonly url?: string
          }[]
        }
      ).__GARDEN_PUBLISHER_E2E_REAL_PREVIEW_STATES__ = transitions
      previewManager.subscribe(({ state, generation, port, url }) =>
        transitions.push({ state, generation, port, url }),
      )
    }
    const publisherFactory = (onProgress: (progress: PublishProgress) => void) => {
      const relay = (progress: PublishProgressEvent): void => {
        const mapped = mapPublishProgress(progress)
        if (mapped) onProgress(mapped)
      }
      if (e2e && e2eRuntimeRoot) {
        return createPublisherForTest({
          workspace,
          runtime: {
            root: resolve(e2eRuntimeRoot),
            nodeExecutable: runtimePath,
            npmCliPath,
            nodeModules: join(workspace, "node_modules"),
          },
          validateDependencies: async () => true,
          verifySite: async () => ({ exitCode: 0 }),
          onProgress: relay,
        })
      }
      return createProductionPublisher({
        workspace,
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        appPath: app.getAppPath(),
        onProgress: relay,
      })
    }
    const trash = createElectronTrashAdapter(shell)
    const imageLibraryAdapter = createElectronImageLibraryAdapter<BrowserWindow>({
      getWindow: () => {
        const window = mainWindow
        return window && !window.isDestroyed() && !window.webContents.isDestroyed()
          ? window
          : undefined
      },
      showOpenDialog: (window, options) => dialog.showOpenDialog(window, options),
      createImageFromBuffer: (bytes) => nativeImage.createFromBuffer(bytes),
      writeClipboard: (text) => clipboard.writeText(text),
    })
    publisherServices = await createPublisherServices({
      workspace,
      trash,
      isTracked,
      preview: previewManager,
      appearanceAssetPicker: createProductionAppearanceAssetPicker(),
      installAppearancePreview: previewAppearance,
      removeAppearancePreview: clearAppearancePreview,
      imageLibraryAdapter,
      openExternal: (url) => shell.openExternal(url),
      clearHttpCache: () => session.defaultSession.clearCache(),
      ...(bundledRuntime ? { runtime: bundledRuntime } : {}),
      online: () => (e2e ? true : net.isOnline()),
      ...(nativeFramework
        ? {
            nativeFramework,
            refreshNativePreview: () => nativePreview && nativePreview.refresh(),
            nativeTrashDirectory: join(app.getPath("userData"), "native-blog-trash"),
          }
        : { branchRepair: createPublishBranchRepair({ workspace }), publisherFactory }),
      ...(e2e && process.env.GARDEN_PUBLISHER_E2E_DEPLOYMENT === "success"
        ? { publishCompletionMessage: "部署成功" }
        : {}),
    })
    unregisterIpc = registerPublisherIpc({
      ipcMain,
      services: {
        ...publisherServices,
        preview: {
          ...publisherServices.preview,
          revealSelection: revealSelectionInCurrentPreview,
        },
      },
      isTrustedSender,
      eventTargets,
      includeBlogManagement: false,
      nativeFramework,
    })
  } catch {
    await publisherServices?.dispose().catch(() => undefined)
    await previewManager?.dispose().catch(() => undefined)
    await appearancePreviewWindowRuntime.disposeCurrent().catch(() => undefined)
    publisherServices = undefined
    previewManager = undefined
    unregisterIpc?.()
    unregisterIpc = undefined
    console.error("The active blog runtime could not start; opening blog recovery.")
  }
  createWindow()
})

app.on("before-quit", (event) => {
  void closeCoordinator.beforeQuit(event)
})

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit()
  }
})
