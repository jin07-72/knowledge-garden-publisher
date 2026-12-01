import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { flushSync } from "react-dom"
import {
  BookOpen,
  Check,
  Eye,
  GitBranch,
  LoaderCircle,
  Palette,
  Settings2,
  Trash2,
  TriangleAlert,
} from "lucide-react"
import type {
  AppError,
  BlogAddLocalRequest,
  BlogCloneRequest,
  BlogCreateLocalRequest,
  BlogLinkOpenRequest,
  BlogRegistryView,
  BlogRegistryStatus,
  ChangeReview,
  DomainCreateRequest,
  DomainRemoveRequest,
  DomainRenameRequest,
  DomainSummary,
  DomainUpdateMetadataRequest,
  GardenApi,
  IpcResult,
  NoteCreateRequest,
  NoteDocument,
  NoteSummary,
  NoteTrashReceipt,
  PreviewStatus,
  PublishProgress,
  PublishRequest,
  Visibility,
  WorkspaceInspection,
  WorkspaceRepairAction,
} from "../../shared/contracts"
import { NoteSidebar } from "./components/NoteSidebar"
import { AppSettingsDialog } from "./components/AppSettingsDialog"
import { AppSettingsProvider, useAppSettings } from "./appSettingsContext"
import { useUiText } from "./uiLanguage"
import { ModalShell } from "./components/ModalShell"
import { MarkdownEditor, type MarkdownEditorHandle } from "./components/MarkdownEditor"
import { PreviewPane } from "./components/PreviewPane"
import { VisibilityMenu } from "./components/VisibilityMenu"
import { PublishReview } from "./components/PublishReview"
import type { HistorySnapshot } from "./components/HistoryView"
import { FirstRun } from "./components/FirstRun"
import { DeleteNoteDialog } from "./components/DeleteNoteDialog"
import { BlogSwitcher } from "./components/BlogSwitcher"
import { BlogManager, type BlogImportUiState } from "./components/BlogManager"
import { DomainManager } from "./components/DomainManager"
import { AppearanceDesigner } from "./components/AppearanceDesigner"
import { WordPressAccess, WordPressManager } from "./components/WordPressManager"
import { nativeBlogFrameworkNames, supportsNativeArticleManagement, type NativeBlogFramework } from "../../shared/appearance"
import { PaneSeparator } from "./components/PaneSeparator"
import { publishedDeploymentStatus } from "./publishDeploymentStatus"
import type { PreviewNavigationRequest, PreviewNavigationResult } from "./previewNavigation"
import "./app.css"

type LoadState = "loading" | "ready" | "error"

const stoppedPreview: PreviewStatus = { state: "stopped", generation: 0 }
const PANE_STORAGE_KEY = "garden-publisher:pane-sizes"
const DEFAULT_PANE_SIZES = { sidebar: 240, editor: 520 }
const MIN_SIDEBAR = 190
const MAX_SIDEBAR = 420
const MIN_EDITOR = 360
const MAX_EDITOR = 900
const MIN_PREVIEW = 360
const COMPACT_PANE_BREAKPOINT = 1050
const DEPLOYMENT_RECHECK_DELAY_MS = 15_000
const MAX_DEPLOYMENT_RECHECKS = 3
let publishDeploymentRequestSequence = 0

function nextPublishDeploymentRequestId(): string {
  publishDeploymentRequestSequence += 1
  return `publish-deployment-${Date.now().toString(36)}-${publishDeploymentRequestSequence.toString(36)}`
}

type PaneSizes = { sidebar: number; editor: number }

function clampPaneSizes(value: PaneSizes, width: number): PaneSizes {
  if (width <= COMPACT_PANE_BREAKPOINT) {
    return {
      sidebar: Math.min(
        value.sidebar,
        Math.min(MAX_SIDEBAR, Math.max(MIN_SIDEBAR, width - MIN_EDITOR)),
      ),
      editor: MIN_EDITOR,
    }
  }
  const sidebar = Math.min(
    value.sidebar,
    Math.min(MAX_SIDEBAR, Math.max(MIN_SIDEBAR, width - MIN_EDITOR - MIN_PREVIEW)),
  )
  return {
    sidebar,
    editor: Math.min(
      value.editor,
      Math.min(MAX_EDITOR, Math.max(MIN_EDITOR, width - sidebar - MIN_PREVIEW)),
    ),
  }
}

function storedPaneSizes(width: number): PaneSizes | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(PANE_STORAGE_KEY) ?? "null") as unknown
    if (
      !value ||
      typeof value !== "object" ||
      !("sidebar" in value) ||
      !("editor" in value) ||
      typeof value.sidebar !== "number" ||
      typeof value.editor !== "number" ||
      !Number.isFinite(value.sidebar) ||
      !Number.isFinite(value.editor) ||
      value.sidebar < MIN_SIDEBAR ||
      value.sidebar > MAX_SIDEBAR ||
      value.editor < MIN_EDITOR ||
      value.editor > MAX_EDITOR
    ) {
      return undefined
    }
    return clampPaneSizes(
      { sidebar: value.sidebar as number, editor: value.editor as number },
      width,
    )
  } catch {
    return undefined
  }
}

function messageFor(error: AppError, fallback: string): string {
  return error.code === "SERVICE_UNAVAILABLE" ? fallback : error.message
}

function movedPath(note: NoteSummary, visibility: Visibility): string {
  const root = visibility === "public" ? "content" : "private"
  return `${root}/${note.domain}/${note.slug}.md`
}

function statusMessageForReview(review: ChangeReview | undefined): string {
  if (!review) return "正在检查可发布变化…"
  if (review.blockedReason) return review.blockedReason
  const visibleGroups = review.groups.filter((group) => group.kind !== "private")
  if (visibleGroups.length === 0) return "当前没有可发布变化"
  const publishable = visibleGroups.filter(
    (group) => group.selection === "default" || group.kind === "appearance",
  ).length
  return publishable === 0 ? "当前没有默认可发布变化（含高级配置修改）" : "可查看并选择要发布的变化"
}

function ConnectedSettingsDialog({ onClose }: { readonly onClose: () => void }): React.JSX.Element | null {
  const settings = useAppSettings()
  if (!settings) return null
  return (
    <AppSettingsDialog
      preferences={settings.preferences}
      status={settings.update}
      error={settings.error}
      onSave={settings.save}
      onCheck={settings.check}
      onDownload={settings.download}
      onInstall={async () => {
        if (await settings.install()) onClose()
      }}
      onClose={onClose}
    />
  )
}

export function PublisherApp({
  api,
  initialRegistry,
  diagnosticsReady = false,
  nativeFramework,
}: {
  readonly api: GardenApi
  readonly initialRegistry: BlogRegistryView
  readonly diagnosticsReady?: boolean
  readonly nativeFramework?: NativeBlogFramework
}): React.JSX.Element {
  const [registry, setRegistry] = useState<BlogRegistryView>(initialRegistry)
  const settings = useAppSettings()
  const t = useUiText()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [managerOpen, setManagerOpen] = useState(false)
  const [domainManagerOpen, setDomainManagerOpen] = useState(false)
  const [appearanceOpen, setAppearanceOpen] = useState(false)
  const [appearanceClearError, setAppearanceClearError] = useState<string>()
  const [statusDetailOpen, setStatusDetailOpen] = useState(false)
  const statusMoreButton = useRef<HTMLButtonElement>(null)
  const statusDetailPopover = useRef<HTMLDivElement>(null)
  const [blogBusy, setBlogBusy] = useState(false)
  const [switchPreparing, setSwitchPreparing] = useState(false)
  const [publishPreparing, setPublishPreparing] = useState(false)
  const [publishOperationActive, setPublishOperationActive] = useState(false)
  const blogBusyRef = useRef(false)
  const registryRequest = useRef(0)
  const [importState, setImportState] = useState<BlogImportUiState>({
    view: "list",
    busy: false,
  })
  const [notes, setNotes] = useState<readonly NoteSummary[]>([])
  const [domains, setDomains] = useState<readonly DomainSummary[]>([])
  const [domainsState, setDomainsState] = useState<LoadState>("loading")
  const [domainError, setDomainError] = useState<string>()
  const [selectedPath, setSelectedPath] = useState<string>()
  const [document, setDocument] = useState<NoteDocument>()
  const documentRef = useRef(document)
  documentRef.current = document
  const visibilityMoveDocument = useRef<NoteDocument | undefined>(undefined)
  const [localPreview, setLocalPreview] = useState<{ path: string; markdown: string }>()
  const [documentError, setDocumentError] = useState<string>()
  const [documentRetry, setDocumentRetry] = useState(0)
  const [notesState, setNotesState] = useState<LoadState>("loading")
  const [notesMessage, setNotesMessage] = useState("正在读取花园…")
  const [preview, setPreview] = useState<PreviewStatus>(stoppedPreview)
  const [previewNavigation, setPreviewNavigation] = useState<PreviewNavigationRequest>()
  const [previewNavigationMessage, setPreviewNavigationMessage] = useState<string>()
  const [changeCount, setChangeCount] = useState<number>()
  const [changeReview, setChangeReview] = useState<ChangeReview>()
  const [changeReviewState, setChangeReviewState] = useState<LoadState>("loading")
  const [changeRefreshError, setChangeRefreshError] = useState<string>()
  const [changeReviewOpen, setChangeReviewOpen] = useState(false)
  const [publishMessage, setPublishMessage] = useState("正在检查可发布变化…")
  const [publishSubmitError, setPublishSubmitError] = useState<AppError>()
  const [publishProgress, setPublishProgress] = useState<PublishProgress>()
  const [publishActionsUrl, setPublishActionsUrl] = useState<string>()
  const [saveStateLabel, setSaveStateLabel] = useState("已保存")
  const [visibilityBusy, setVisibilityBusy] = useState(false)
  const [visibilityError, setVisibilityError] = useState<{
    path: string
    title: string
    message: string
  }>()
  const [pendingVisibility, setPendingVisibility] = useState<{
    note: NoteSummary
    visibility: Visibility
  }>()
  const [visibilityNotice, setVisibilityNotice] = useState<{
    path: string
    messages: readonly string[]
  }>()
  const [pendingDelete, setPendingDelete] = useState<NoteSummary>()
  const [trashNotice, setTrashNotice] = useState<string>()
  const [workspaceWidth, setWorkspaceWidth] = useState(window.innerWidth || 1440)
  const initialPaneSizes = useRef(storedPaneSizes(workspaceWidth))
  const [paneSizes, setPaneSizes] = useState(initialPaneSizes.current ?? DEFAULT_PANE_SIZES)
  const [customPaneSizes, setCustomPaneSizes] = useState(Boolean(initialPaneSizes.current))
  const confirmationCancel = useRef<HTMLButtonElement>(null)
  const postDeleteFocus = useRef<HTMLButtonElement>(null)
  const appMounted = useRef(true)
  const workspace = useRef<HTMLDivElement>(null)
  const markdownEditor = useRef<MarkdownEditorHandle>(null)
  const appearanceGeneration = useRef(0)
  const appearanceSession = useRef<string | undefined>(undefined)
  const notesRequest = useRef(0)
  const domainsRequest = useRef(0)
  const loadedBlogId = useRef(initialRegistry.activeBlogId)
  const publishBlogId = useRef(initialRegistry.activeBlogId)
  const previewRequest = useRef(0)
  const previewNavigationId = useRef(0)
  const latestPreviewNavigation = useRef<PreviewNavigationRequest | undefined>(undefined)
  const changesRequest = useRef(0)
  const changeRetryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const internalFlushCount = useRef(0)
  const hasChangeReview = useRef(false)
  const pendingPublishRequest = useRef<PublishRequest | undefined>(undefined)
  const publishAttempt = useRef(0)
  const publishStatusGeneration = useRef(0)
  const previewStart = useRef<ReturnType<GardenApi["preview"]["start"]> | undefined>(undefined)
  const publishDeploymentGeneration = useRef(0)
  const publishDeploymentRequest = useRef<string | undefined>(undefined)
  const publishDeploymentTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const publishCompletionHandled = useRef(false)

  const cancelPublishDeployment = useCallback((): void => {
    const requestId = publishDeploymentRequest.current
    publishDeploymentGeneration.current += 1
    publishDeploymentRequest.current = undefined
    publishCompletionHandled.current = false
    if (publishDeploymentTimer.current !== undefined) {
      clearTimeout(publishDeploymentTimer.current)
      publishDeploymentTimer.current = undefined
    }
    if (requestId) {
      void Promise.resolve()
        .then(() => api.history.cancel({ requestId }))
        .catch(() => undefined)
    }
  }, [api])

  const safePaneSizes = useMemo(
    () => clampPaneSizes(paneSizes, workspaceWidth),
    [paneSizes, workspaceWidth],
  )
  const compactPanes = workspaceWidth <= COMPACT_PANE_BREAKPOINT
  const activeBlog = registry.blogs.find((blog) => blog.id === registry.activeBlogId)
  const publicWebsiteUrl =
    activeBlog?.website.source === "manual" || activeBlog?.website.source === "quartz"
      ? activeBlog.website.url
      : undefined

  const showUnexpectedPublishError = (error: unknown, fallback: string): void => {
    const message = error instanceof Error ? error.message : fallback
    pendingPublishRequest.current = undefined
    setPublishProgress(undefined)
    setPublishMessage(message)
    setPublishSubmitError({ code: "INTERNAL_ERROR", message })
  }

  const showPublishError = (error: AppError, fallback: string): void => {
    const message = messageFor(error, fallback)
    setPublishProgress(undefined)
    setPublishMessage(message)
    setPublishSubmitError({ ...error, message })
  }

  const setBlogOperationBusy = useCallback((busy: boolean): void => {
    blogBusyRef.current = busy
    setBlogBusy(busy)
    setImportState((current) => ({ ...current, busy }))
  }, [])

  const runBlogOperation = useCallback(
    async (operation: () => Promise<void>): Promise<void> => {
      if (blogBusyRef.current) return
      setBlogOperationBusy(true)
      setImportState((current) => ({ ...current, error: undefined }))
      try {
        await operation()
      } catch (failure) {
        if (appMounted.current) {
          setImportState((current) => ({
            ...current,
            error: failure instanceof Error ? failure.message : "博客操作失败，请重试。",
          }))
          setManagerOpen(true)
        }
      } finally {
        if (appMounted.current) setBlogOperationBusy(false)
      }
    },
    [setBlogOperationBusy],
  )

  const refreshBlogs = useCallback(async (): Promise<BlogRegistryView> => {
    const request = ++registryRequest.current
    const result = await api.blogs.list()
    if (!result.ok) throw new Error(result.error.message)
    if (appMounted.current && request === registryRequest.current) setRegistry(result.value)
    return result.value
  }, [api])

  const clearAppearancePreview = useCallback(
    async (request: Parameters<GardenApi["appearance"]["clearPreview"]>[0]) => {
      const result = await api.appearance.clearPreview(request)
      if (result.ok && appearanceSession.current === request.sessionId) {
        appearanceSession.current = undefined
      }
      return result
    },
    [api],
  )

  const flushEditorBeforeMutation = useCallback(async (): Promise<boolean> => {
    internalFlushCount.current += 1
    try {
      return (await markdownEditor.current?.flush()) ?? true
    } finally {
      internalFlushCount.current -= 1
    }
  }, [])

  const appearanceApi = useMemo<GardenApi["appearance"]>(
    () => ({
      ...api.appearance,
      preview: async (request) => {
        appearanceSession.current = request.sessionId
        return api.appearance.preview(request)
      },
      clearPreview: clearAppearancePreview,
      apply: async (request) => {
        const generation = appearanceGeneration.current
        const saved = await flushEditorBeforeMutation()
        if (!saved || !appMounted.current || generation !== appearanceGeneration.current) {
          return {
            ok: false,
            error: {
              code: "INTERNAL_ERROR",
              message: saved
                ? "外观会话已结束，请重新打开后再应用。"
                : "当前笔记保存失败，未应用外观。",
            },
          }
        }
        return api.appearance.apply(request)
      },
    }),
    [api, clearAppearancePreview, flushEditorBeforeMutation],
  )

  const switchBlog = useCallback(
    (id: string): void => {
      if (id === registry.activeBlogId || blogBusyRef.current) return
      appearanceGeneration.current += 1
      setAppearanceClearError(undefined)
      const appearanceSessionId = appearanceSession.current
      cancelPublishDeployment()
      setPublishProgress(undefined)
      setPublishActionsUrl(undefined)
      void runBlogOperation(async () => {
        flushSync(() => setSwitchPreparing(true))
        let restoreEditing = true
        try {
          if (appearanceSessionId) {
            let cleared: Awaited<ReturnType<GardenApi["appearance"]["clearPreview"]>>
            try {
              cleared = await clearAppearancePreview({ sessionId: appearanceSessionId })
            } catch (failure) {
              if (appMounted.current) {
                setAppearanceClearError(
                  failure instanceof Error ? failure.message : "无法清理旧外观预览。",
                )
              }
              return
            }
            if (!cleared.ok) {
              if (appMounted.current) setAppearanceClearError(cleared.error.message)
              return
            }
          }
          if (appMounted.current) setAppearanceOpen(false)
          const editorSaved = (await markdownEditor.current?.flushSave()) ?? true
          if (!editorSaved) throw new Error("当前笔记保存失败，未切换博客。")
          const result = await api.blogs.switch({ id, editorSaved: true })
          if (!result.ok) throw new Error(result.error.message)
          restoreEditing = false
        } finally {
          if (restoreEditing && appMounted.current) setSwitchPreparing(false)
        }
      })
    },
    [api, cancelPublishDeployment, clearAppearancePreview, registry.activeBlogId, runBlogOperation],
  )

  useEffect(
    () =>
      api.blogs.onImportProgress((progress) => {
        if (!appMounted.current) return
        setImportState((current) => ({ ...current, progress }))
      }),
    [api],
  )

  const selectedNote = useMemo(
    () => notes.find((note) => note.path === selectedPath),
    [notes, selectedPath],
  )
  const previewMarkdown =
    selectedNote && localPreview?.path === selectedNote.path
      ? localPreview.markdown
      : selectedNote && document?.path === selectedNote.path
        ? document.markdown
        : undefined

  useEffect(() => {
    setLocalPreview(undefined)
    latestPreviewNavigation.current = undefined
    setPreviewNavigation(undefined)
    setPreviewNavigationMessage(undefined)
  }, [selectedPath])

  const requestPreviewNavigation = useCallback(
    (selection: { readonly text: string; readonly positionRatio: number }): void => {
      if (!document) return
      previewNavigationId.current += 1
      const request: PreviewNavigationRequest = {
        id: previewNavigationId.current,
        documentPath: document.path,
        text: selection.text,
        positionRatio: selection.positionRatio,
      }
      latestPreviewNavigation.current = request
      setPreviewNavigation(request)
      setPreviewNavigationMessage("正在定位预览…")
    },
    [document],
  )

  const reportPreviewNavigation = useCallback(
    (requestId: number, result: PreviewNavigationResult): void => {
      const request = latestPreviewNavigation.current
      if (
        !request ||
        request.id !== requestId ||
        request.documentPath !== documentRef.current?.path
      )
        return
      setPreviewNavigationMessage(
        result === "found"
          ? "已定位到预览"
          : result === "not-found"
            ? "预览中未找到对应内容"
            : "当前预览尚未就绪",
      )
    },
    [],
  )

  const revealInExactPreview = useCallback(
    async (request: PreviewNavigationRequest, url: string): Promise<PreviewNavigationResult> => {
      const result = await api.preview.revealSelection?.({
        url,
        text: request.text,
        positionRatio: request.positionRatio,
      })
      return result?.ok ? result.value : "not-ready"
    },
    [api],
  )

  const selectNote = useCallback(
    async (path: string): Promise<void> => {
      if (path === selectedPath) return
      const safeToSwitch = (await markdownEditor.current?.flush()) ?? true
      if (safeToSwitch && appMounted.current) {
        setDocument(undefined)
        setSelectedPath(path)
      }
    },
    [selectedPath],
  )

  useEffect(() => {
    appMounted.current = true
    const unsubscribeBeforeClose = api.lifecycle.onBeforeClose(({ requestId }) => {
      setSaveStateLabel("正在安全保存并关闭…")
      void Promise.resolve()
        .then(() => markdownEditor.current?.flush() ?? true)
        .then(
          async (success) => {
            if (!success && appMounted.current) setSaveStateLabel("保存失败，窗口仍保持打开")
            await api.lifecycle.acknowledgeClose({ requestId, success })
          },
          async () => {
            if (appMounted.current) setSaveStateLabel("保存失败，窗口仍保持打开")
            await api.lifecycle.acknowledgeClose({ requestId, success: false })
          },
        )
        .catch(() => {
          if (appMounted.current) setSaveStateLabel("关闭确认失败，窗口仍保持打开")
        })
    })
    const unsubscribeCloseBlocked = api.lifecycle.onCloseBlocked((message) => {
      if (appMounted.current) setSaveStateLabel(message)
    })
    return () => {
      appMounted.current = false
      if (changeRetryTimer.current !== undefined) {
        clearTimeout(changeRetryTimer.current)
        changeRetryTimer.current = undefined
      }
      appearanceGeneration.current += 1
      const sessionId = appearanceSession.current
      if (sessionId) void clearAppearancePreview({ sessionId }).catch(() => undefined)
      publishAttempt.current += 1
      publishStatusGeneration.current += 1
      pendingPublishRequest.current = undefined
      unsubscribeBeforeClose()
      unsubscribeCloseBlocked()
    }
  }, [api, clearAppearancePreview])

  useEffect(() => {
    const updateWidth = (width: number): void => {
      if (Number.isFinite(width) && width > 0) setWorkspaceWidth(width)
    }
    const measure = (): void => {
      updateWidth(workspace.current?.clientWidth || window.innerWidth || 1440)
    }
    measure()
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver((entries) => {
            updateWidth(entries[0]?.contentRect.width || window.innerWidth || 1440)
          })
    if (workspace.current) observer?.observe(workspace.current)
    window.addEventListener("resize", measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener("resize", measure)
    }
  }, [])

  const loadNotes = useCallback(async () => {
    const request = ++notesRequest.current
    setNotesState("loading")
    setNotesMessage("正在读取花园…")
    let result: Awaited<ReturnType<GardenApi["notes"]["list"]>>
    try {
      result = await api.notes.list()
    } catch (error) {
      if (request !== notesRequest.current) return
      setNotesState("error")
      setNotesMessage(error instanceof Error ? error.message : "无法读取笔记列表")
      return
    }
    if (request !== notesRequest.current) return
    if (!result.ok) {
      setNotesState("error")
      setNotesMessage(result.error.message)
      return
    }
    setNotes(result.value)
    setNotesState("ready")
    setNotesMessage(result.value.length === 0 ? "花园里还没有笔记" : "")
    setSelectedPath((current) =>
      current && result.value.some((note) => note.path === current)
        ? current
        : result.value[0]?.path,
    )
  }, [api])

  const loadDomains = useCallback(async (): Promise<void> => {
    const request = ++domainsRequest.current
    setDomainsState("loading")
    setDomainError(undefined)
    let result: Awaited<ReturnType<GardenApi["domains"]["list"]>>
    try {
      result = await api.domains.list()
    } catch (error) {
      if (request !== domainsRequest.current) return
      setDomainsState("error")
      setDomainError(error instanceof Error ? error.message : "无法读取领域列表。")
      return
    }
    if (request !== domainsRequest.current) return
    if (!result.ok) {
      setDomainsState("error")
      setDomainError(result.error.message)
      return
    }
    setDomains(result.value)
    setDomainsState("ready")
  }, [api])

  useEffect(() => {
    if (loadedBlogId.current === registry.activeBlogId) return
    loadedBlogId.current = registry.activeBlogId
    void loadNotes()
    void loadDomains()
  }, [loadDomains, loadNotes, registry.activeBlogId])

  const applyPreview = useCallback((next: PreviewStatus): void => {
    setPreview((current) => {
      if (next.generation < current.generation) return current
      if (next.state === "error" && !next.lastSuccessfulUrl && current.lastSuccessfulUrl) {
        return { ...next, lastSuccessfulUrl: current.lastSuccessfulUrl }
      }
      return next
    })
  }, [])

  const startPreview = useCallback(() => {
    if (!previewStart.current) {
      previewStart.current = api.preview.start({ preferredPort: 8080 }).finally(() => {
        previewStart.current = undefined
      })
    }
    return previewStart.current
  }, [api])

  const loadChanges = useCallback(
    async (expectedPublishGeneration?: number): Promise<ChangeReview | undefined> => {
      if (changeRetryTimer.current !== undefined) {
        clearTimeout(changeRetryTimer.current)
        changeRetryTimer.current = undefined
      }
      const request = ++changesRequest.current
      const stale = (): boolean =>
        request !== changesRequest.current ||
        (expectedPublishGeneration !== undefined &&
          expectedPublishGeneration !== publishDeploymentGeneration.current)
      pendingPublishRequest.current = undefined
      setPublishSubmitError(undefined)
      setChangeRefreshError(undefined)
      // Keep the last successful review visible while refreshing so opening the
      // dialog does not blank out known changes. Only an initial load blocks it.
      if (!hasChangeReview.current) setChangeReviewState("loading")
      let result: Awaited<ReturnType<GardenApi["changes"]["list"]>>
      try {
        result = await api.changes.list()
      } catch (error) {
        if (stale()) return
        const message = error instanceof Error ? error.message : "无法检查可发布变化"
        if (hasChangeReview.current) {
          setChangeRefreshError(message)
          setPublishMessage(message)
          return
        }
        setChangeReview(undefined)
        setChangeCount(undefined)
        setChangeReviewState("error")
        setPublishMessage(message)
        return
      }
      if (stale()) return
      if (!result.ok) {
        if (result.error.code === "CHANGE_SCAN_CANCELLED") {
          if (!hasChangeReview.current && appMounted.current) {
            changeRetryTimer.current = setTimeout(() => {
              changeRetryTimer.current = undefined
              if (
                appMounted.current &&
                request === changesRequest.current &&
                !hasChangeReview.current
              ) {
                void loadChanges(expectedPublishGeneration)
              }
            }, 120)
          }
          return
        }
        const message = messageFor(result.error, "发布检查暂不可用。")
        if (hasChangeReview.current) {
          setChangeRefreshError(message)
          setPublishMessage(message)
          return
        }
        setChangeReview(undefined)
        setChangeCount(undefined)
        setChangeReviewState("error")
        setPublishMessage(message)
        return
      }
      hasChangeReview.current = true
      setChangeReview(result.value)
      setChangeReviewState("ready")
      setChangeRefreshError(undefined)
      const publishable = result.value.groups.filter(
        (group) => group.selection === "default" || group.kind === "appearance",
      ).length
      setChangeCount(publishable)
      setPublishMessage(statusMessageForReview(result.value))
      return result.value
    },
    [api],
  )

  const appearanceChanged = useCallback(
    (generation: number): void => {
      if (generation !== appearanceGeneration.current) return
      void loadChanges()
    },
    [loadChanges],
  )

  useEffect(() => {
    if (publishBlogId.current === registry.activeBlogId) return
    publishBlogId.current = registry.activeBlogId
    publishAttempt.current += 1
    changesRequest.current += 1
    if (changeRetryTimer.current !== undefined) {
      clearTimeout(changeRetryTimer.current)
      changeRetryTimer.current = undefined
    }
    pendingPublishRequest.current = undefined
    cancelPublishDeployment()
    setPublishProgress(undefined)
    setPublishActionsUrl(undefined)
    hasChangeReview.current = false
    setChangeReview(undefined)
    setChangeCount(undefined)
    setChangeRefreshError(undefined)
    setChangeReviewOpen(false)
    setChangeReviewState("loading")
    setPublishMessage("正在检查可发布变化…")

    const activeBlogId = registry.activeBlogId
    void Promise.resolve()
      .then(() => api.changes.cancel())
      .catch(() => undefined)
      .then(() => {
        if (!appMounted.current || publishBlogId.current !== activeBlogId) return
        void loadChanges()
      })
  }, [api, cancelPublishDeployment, loadChanges, registry.activeBlogId])

  const applyPublishProgress = useCallback(
    (next: PublishProgress): void => {
      publishStatusGeneration.current += 1
      setPublishOperationActive(next.phase !== "complete" && next.phase !== "failed")
      if (next.phase === "complete" && publishCompletionHandled.current) return
      if (next.phase === "validating") {
        cancelPublishDeployment()
        setPublishActionsUrl(undefined)
      }
      setPublishProgress(next)
      if (next.phase !== "complete") return

      publishCompletionHandled.current = true
      const generation = ++publishDeploymentGeneration.current
      setPublishProgress({
        phase: "deploying",
        message: "代码已推送，正在等待 GitHub Pages 部署…",
        percent: 100,
      })
      void loadChanges(generation)

      let rechecks = 0
      const checkDeployment = async (): Promise<void> => {
        if (!appMounted.current || generation !== publishDeploymentGeneration.current) return
        const requestId = nextPublishDeploymentRequestId()
        publishDeploymentRequest.current = requestId
        const [gitOutcome, deploymentsOutcome] = await Promise.allSettled([
          api.history.git({ limit: 1, requestId }),
          api.history.deployments({ limit: 20, requestId }),
        ])
        if (
          !appMounted.current ||
          generation !== publishDeploymentGeneration.current ||
          requestId !== publishDeploymentRequest.current
        ) {
          return
        }
        publishDeploymentRequest.current = undefined
        const git = gitOutcome.status === "fulfilled" ? gitOutcome.value : undefined
        const deployments =
          deploymentsOutcome.status === "fulfilled" ? deploymentsOutcome.value : undefined
        let keepWaiting = true
        if (deployments?.ok) setPublishActionsUrl(deployments.value.actionsUrl)
        if (!git?.ok || !deployments?.ok) {
          setPublishProgress({
            phase: "deploying",
            message: "代码已推送，暂时无法确认部署状态。",
            percent: 100,
          })
        } else {
          const status = publishedDeploymentStatus(git.value[0], deployments.value)
          setPublishActionsUrl(status.actionsUrl)
          setPublishProgress(status.progress)
          keepWaiting = status.progress.phase === "deploying"
        }
        if (
          keepWaiting &&
          rechecks < MAX_DEPLOYMENT_RECHECKS &&
          generation === publishDeploymentGeneration.current
        ) {
          rechecks += 1
          publishDeploymentTimer.current = setTimeout(() => {
            publishDeploymentTimer.current = undefined
            void checkDeployment()
          }, DEPLOYMENT_RECHECK_DELAY_MS)
        }
      }
      void checkDeployment()
    },
    [api, cancelPublishDeployment, loadChanges],
  )

  const refreshPublishStatus = useCallback(async (): Promise<void> => {
    const generation = publishStatusGeneration.current
    let result: Awaited<ReturnType<GardenApi["publish"]["status"]>>
    try {
      result = await api.publish.status()
    } catch {
      return
    }
    if (!appMounted.current || generation !== publishStatusGeneration.current || !result.ok) return
    setPublishOperationActive(result.value.active)
  }, [api])

  useEffect(() => {
    const unsubscribeRecovery = api.notes.onRecovery(({ restored, conflicts }) => {
      if (!appMounted.current) return
      if (restored.length > 0) {
        setTrashNotice(`已从 Windows 回收站恢复 ${restored.length} 项，笔记列表已更新。`)
        void loadNotes()
        void loadDomains()
      }
      if (conflicts.length > 0) {
        setTrashNotice(`回收站恢复项与 ${conflicts[0]} 冲突；恢复副本仍安全保留在恢复区。`)
      }
    })
    void loadNotes()
    void loadDomains()
    const currentPreviewRequest = ++previewRequest.current
    void api.preview
      .status()
      .then(async (result) => {
        if (currentPreviewRequest !== previewRequest.current) return
        if (!result.ok) {
          applyPreview({ state: "error", generation: 0, error: result.error })
          return
        }
        applyPreview(result.value)
        if (result.value.state === "stopped" && !nativeFramework) {
          const started = await startPreview()
          if (currentPreviewRequest !== previewRequest.current) return
          applyPreview(
            started.ok
              ? started.value
              : { state: "error", generation: result.value.generation, error: started.error },
          )
        }
      })
      .catch((error: unknown) => {
        if (currentPreviewRequest !== previewRequest.current) return
        setPreview((current) => ({
          state: "error",
          generation: current.generation,
          lastSuccessfulUrl: current.lastSuccessfulUrl ?? current.url,
          error: {
            code: "INTERNAL_ERROR",
            message: error instanceof Error ? error.message : "无法读取预览状态",
          },
        }))
      })
    void loadChanges()
    const unsubscribePreview = api.preview.onProgress(applyPreview)
    const unsubscribePublish = api.publish.onProgress(applyPublishProgress)
    void refreshPublishStatus()
    return () => {
      unsubscribeRecovery()
      unsubscribePreview()
      unsubscribePublish()
      notesRequest.current += 1
      domainsRequest.current += 1
      previewRequest.current += 1
      changesRequest.current += 1
      void api.changes.cancel()
      cancelPublishDeployment()
    }
  }, [
    api,
    applyPreview,
    applyPublishProgress,
    cancelPublishDeployment,
    loadChanges,
    loadDomains,
    loadNotes,
    nativeFramework,
    refreshPublishStatus,
    startPreview,
  ])

  useEffect(() => {
    if (!customPaneSizes) return
    if (paneSizes.sidebar !== safePaneSizes.sidebar || paneSizes.editor !== safePaneSizes.editor) {
      setPaneSizes(safePaneSizes)
    }
    try {
      localStorage.setItem(PANE_STORAGE_KEY, JSON.stringify(safePaneSizes))
    } catch {
      // Persistence is optional; resizing must keep working when storage is unavailable or full.
    }
  }, [customPaneSizes, paneSizes, safePaneSizes])

  useEffect(() => {
    if (!statusDetailOpen) return
    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (
        statusDetailPopover.current?.contains(target) ||
        statusMoreButton.current?.contains(target)
      ) {
        return
      }
      setStatusDetailOpen(false)
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setStatusDetailOpen(false)
      }
    }
    window.document.addEventListener("pointerdown", handlePointerDown)
    window.document.addEventListener("keydown", handleKeyDown)
    return () => {
      window.document.removeEventListener("pointerdown", handlePointerDown)
      window.document.removeEventListener("keydown", handleKeyDown)
    }
  }, [statusDetailOpen])

  const resizeSidebar = (sidebar: number): void => {
    setCustomPaneSizes(true)
    setPaneSizes((current) => ({
      ...current,
      sidebar: Math.min(
        MAX_SIDEBAR,
        Math.max(
          MIN_SIDEBAR,
          Math.min(sidebar, workspaceWidth - safePaneSizes.editor - MIN_PREVIEW),
        ),
      ),
    }))
  }
  const resizeEditor = (editor: number): void => {
    setCustomPaneSizes(true)
    setPaneSizes((current) => ({
      ...current,
      editor: Math.min(
        MAX_EDITOR,
        Math.max(
          MIN_EDITOR,
          Math.min(editor, workspaceWidth - safePaneSizes.sidebar - MIN_PREVIEW),
        ),
      ),
    }))
  }

  useEffect(() => {
    if (!selectedPath) {
      setDocument(undefined)
      setDocumentError(undefined)
      return
    }
    if (visibilityMoveDocument.current?.path === selectedPath) {
      const movedDocument = visibilityMoveDocument.current
      visibilityMoveDocument.current = undefined
      setDocument(movedDocument)
      setDocumentError(undefined)
      return
    }
    let active = true
    setDocument(undefined)
    setDocumentError(undefined)
    void api.notes
      .read({ path: selectedPath })
      .then((result) => {
        if (!active) return
        if (result.ok) setDocument(result.value)
        else setDocumentError(result.error.message)
      })
      .catch((error: unknown) => {
        if (!active) return
        setDocumentError(error instanceof Error ? error.message : "无法读取这篇笔记")
      })
    return () => {
      active = false
    }
  }, [api, documentRetry, selectedPath])

  const createNote = async (request: NoteCreateRequest): Promise<string | undefined> => {
    if (!(await flushEditorBeforeMutation())) {
      return "当前笔记保存失败，已保留编辑内容。"
    }
    const result = await api.notes.create(request)
    if (!appMounted.current) return undefined
    if (!result.ok) return result.error.message
    const created: NoteSummary = {
      path: result.value.path,
      domain: request.domain,
      slug: request.slug,
      title: request.title,
      date: request.date,
      description: request.description,
      visibility: request.visibility,
      updatedAt: result.value.updatedAt,
      tags: request.tags,
    }
    setNotes((current) => [created, ...current])
    setSelectedPath(created.path)
    setDocument({
      path: created.path,
      markdown: request.body ?? `# ${request.title}\n`,
      mtimeMs: result.value.mtimeMs,
      contentHash: result.value.contentHash,
    })
    void loadDomains()
    if (request.visibility === "public") void loadChanges()
    return undefined
  }

  const changeVisibility = async (note: NoteSummary, visibility: Visibility): Promise<void> => {
    if (visibility === note.visibility || visibilityBusy) return
    let flushedMarkdown: string | undefined
    if (note.path === selectedPath) {
      if (!(await flushEditorBeforeMutation())) {
        setVisibilityError({
          path: note.path,
          title: note.title,
          message: "当前笔记保存失败，已保留编辑内容。",
        })
        return
      }
      flushedMarkdown = markdownEditor.current?.currentMarkdown()
    }
    setVisibilityBusy(true)
    setVisibilityError(undefined)
    try {
      const result = await api.notes.changeVisibility({ path: note.path, visibility })
      if (!appMounted.current) return
      if (!result.ok) {
        setVisibilityError({ path: note.path, title: note.title, message: result.error.message })
        return
      }
      const nextPath = movedPath(note, visibility)
      const currentDocument = documentRef.current
      const movedDocument =
        currentDocument?.path === note.path
          ? {
              ...currentDocument,
              path: nextPath,
              markdown: flushedMarkdown ?? currentDocument.markdown,
            }
          : undefined
      visibilityMoveDocument.current = movedDocument
      setNotes((current) =>
        current.map((candidate) =>
          candidate.path === note.path ? { ...candidate, visibility, path: nextPath } : candidate,
        ),
      )
      setSelectedPath((current) => (current === note.path ? nextPath : current))
      if (movedDocument) {
        setDocument(movedDocument)
        setLocalPreview({ path: nextPath, markdown: movedDocument.markdown })
      }
      const consequenceMessages = [
        ...(result.value.linkEditedPaths?.length
          ? [`已自动清理 ${result.value.linkEditedPaths.length} 个页面中的入站链接`]
          : []),
        ...(result.value.pendingPublicDeletion ? ["仍在线，等待发布下架"] : []),
        ...(result.value.historyWarning ? ["Git 历史仍可能保留公开内容"] : []),
        ...result.value.warnings.map((warning) => warning.message),
      ]
      setVisibilityNotice(
        consequenceMessages.length > 0
          ? { path: nextPath, messages: consequenceMessages }
          : undefined,
      )
      void loadDomains()
      void loadChanges()
    } catch (error) {
      if (!appMounted.current) return
      setVisibilityError({
        path: note.path,
        title: note.title,
        message: error instanceof Error ? error.message : "无法更改这篇笔记的可见性",
      })
    } finally {
      if (appMounted.current) setVisibilityBusy(false)
    }
  }

  const requestVisibility = (note: NoteSummary, visibility: Visibility): void => {
    if (visibility === note.visibility || visibilityBusy) return
    setVisibilityError(undefined)
    if (note.visibility === "public" && visibility === "private") {
      setPendingVisibility({ note, visibility })
      return
    }
    void changeVisibility(note, visibility)
  }

  const deleteNote = async (note: NoteSummary): Promise<NoteTrashReceipt> => {
    if (note.path === selectedPath && !(await flushEditorBeforeMutation())) {
      throw new Error("当前笔记保存失败，编辑内容已保留；未执行删除。")
    }
    const result = await api.notes.trash({ path: note.path })
    if (!result.ok) throw new Error(messageFor(result.error, "无法将笔记移入回收站。"))
    if (!appMounted.current) return result.value
    setNotes((current) => current.filter((candidate) => candidate.path !== note.path))
    if (selectedPath === note.path) {
      setSelectedPath(undefined)
      setDocument(undefined)
      setDocumentError(undefined)
    }
    const deletionMessages = [
      result.value.recoveryPath
        ? `文章已移到本地恢复目录 ${result.value.recoveryPath}`
        : result.value.pendingPublicDeletion
        ? "笔记已移入回收站；已发布的在线副本仍会保留，直到再次发布下架变化。"
        : "笔记已移入 Windows 回收站。",
      ...(result.value.attachmentCleanup.status === "failed" ||
      result.value.attachmentCleanup.status === "retained-ambiguous"
        ? [result.value.attachmentCleanup.message]
        : result.value.attachmentCleanup.status === "trashed"
          ? ["专属附件也已移入 Windows 回收站。"]
          : []),
    ]
    setTrashNotice(deletionMessages.join(" "))
    void loadDomains()
    void loadChanges()
    return result.value
  }

  const loadHistory = useCallback(
    async (requestId: string): Promise<HistorySnapshot> => {
      const [git, deployments] = await Promise.all([
        api.history.git({ limit: 20, requestId }),
        api.history.deployments({ limit: 20, requestId }),
      ])
      if (!git.ok) throw new Error(messageFor(git.error, "本地发布历史暂不可用。"))
      if (!deployments.ok) throw new Error(messageFor(deployments.error, "部署历史暂不可用。"))
      return { commits: git.value, deployments: deployments.value }
    },
    [api],
  )
  const cancelHistory = useCallback(
    async (requestId: string): Promise<void> => {
      await api.history.cancel({ requestId })
    },
    [api],
  )
  const openHistoryLink = useCallback(
    async (url: string): Promise<void> => {
      const result = await api.history.openLink({ url })
      if (!result.ok) throw new Error(result.error.message || "无法打开链接。")
    },
    [api],
  )

  const previewLabel: Record<PreviewStatus["state"], string> = {
    stopped: t("预览未启动", "Preview stopped"),
    starting: t("预览启动中", "Starting preview"),
    ready: t("预览就绪", "Preview ready"),
    building: t("预览更新中", "Building preview"),
    error: t("预览出错", "Preview failed"),
    stopping: t("预览停止中", "Stopping preview"),
  }
  const displayedSaveState = {
    "已保存": t("已保存", "Saved"),
    "保存中…": t("保存中…", "Saving…"),
    "保存失败": t("保存失败", "Save failed"),
    "正在安全保存并关闭…": t("正在安全保存并关闭…", "Saving and closing…"),
    "保存失败，窗口仍保持打开": t("保存失败，窗口仍保持打开", "Save failed. The window is still open."),
  }[saveStateLabel] ?? saveStateLabel
  const updateAvailable = settings?.update.state === "available" || settings?.update.state === "ready"

  const chooseLocalBlog = (): void => {
    setManagerOpen(true)
    setImportState((current) => ({ ...current, view: "local", localSelection: undefined }))
    void runBlogOperation(async () => {
      const result = await api.blogs.chooseLocal()
      if (!result.ok) throw new Error(result.error.message)
      if (appMounted.current && result.value) {
        setImportState((current) => ({ ...current, view: "local", localSelection: result.value }))
      }
    })
  }

  const addLocalBlog = (request: BlogAddLocalRequest): void => {
    void runBlogOperation(async () => {
      const generation = ++registryRequest.current
      const result = await api.blogs.addLocal(request)
      if (!result.ok) throw new Error(result.error.message)
      if (appMounted.current && generation === registryRequest.current) {
        setRegistry(result.value)
        setImportState({ view: "list", busy: true })
      }
    })
  }

  const cloneBlog = (request: BlogCloneRequest): void => {
    void runBlogOperation(async () => {
      setImportState((current) => ({ ...current, view: "clone", progress: undefined }))
      const normalized = { ...request, name: request.name?.trim() || undefined }
      const result = await api.blogs.clone(normalized)
      if (!result.ok) throw new Error(result.error.message)
      await refreshBlogs()
      if (appMounted.current) setImportState({ view: "list", busy: true })
    })
  }

  const installBlog = (path: string): void => {
    void runBlogOperation(async () => {
      const result = await api.blogs.install({ path })
      if (!result.ok) throw new Error(result.error.message)
      if (!result.value.valid) throw new Error(result.value.message)
      if (appMounted.current) {
        setImportState((current) => ({
          ...current,
          view: "local",
          localSelection: { path, inspection: result.value },
        }))
      }
    })
  }

  const updateRegistry = (operation: () => Promise<IpcResult<BlogRegistryView>>): void => {
    void runBlogOperation(async () => {
      const request = ++registryRequest.current
      const result = await operation()
      if (!result.ok) throw new Error(result.error.message)
      if (appMounted.current && request === registryRequest.current) setRegistry(result.value)
    })
  }

  const openBlogLink = (id: string, kind: BlogLinkOpenRequest["kind"]): void => {
    void runBlogOperation(async () => {
      const result = await api.blogs.openLink({ id, kind })
      if (!result.ok) throw new Error(result.error.message)
    })
  }

  const updateBlogWebsite = (id: string, websiteUrl: string | null): void => {
    updateRegistry(() => api.blogs.updateWebsite({ id, websiteUrl }))
  }

  const applyDomainMutation = async (
    operation: () => Promise<Awaited<ReturnType<GardenApi["domains"]["list"]>>>,
    reloadNotes = true,
  ): Promise<readonly DomainSummary[]> => {
    domainsRequest.current += 1
    try {
      const result = await operation()
      if (!result.ok) throw new Error(result.error.message)
      if (appMounted.current) {
        setDomains(result.value)
        setDomainsState("ready")
        setDomainError(undefined)
        if (reloadNotes) void loadNotes()
        void loadChanges()
      }
      return result.value
    } catch (failure) {
      if (appMounted.current) void loadDomains()
      throw failure
    }
  }

  const editorImages = useMemo<GardenApi["images"]>(
    () => ({
      ...api.images,
      commit: async (request) => {
        const result = await api.images.commit(request)
        if (result.ok && appMounted.current && request.path.startsWith("content/")) {
          void loadChanges()
        }
        return result
      },
      delete: async (request) => {
        const result = await api.images.delete(request)
        if (result.ok && appMounted.current && request.path.startsWith("content/")) {
          void loadChanges()
        }
        return result
      },
    }),
    [api, loadChanges],
  )

  const renderedAppearanceGeneration = appearanceGeneration.current

  return (
    <main
      className="app-shell"
      data-workspace-diagnostics={diagnosticsReady ? "ready" : "checking"}
    >
      <header className="topbar">
        <div className="brand-mark" aria-hidden="true">
          <BookOpen size={18} />
        </div>
        <div>
          <p className="eyebrow">{t("个人知识花园", "Personal knowledge garden")}</p>
          <h1>~/Knowledge Garden</h1>
        </div>
        <BlogSwitcher
          registry={registry}
          disabled={blogBusy}
          onSwitch={switchBlog}
          onOpenLink={openBlogLink}
          onAddLocal={chooseLocalBlog}
          onClone={() => {
            setManagerOpen(true)
            setImportState((current) => ({ ...current, view: "clone", error: undefined }))
          }}
          onManage={() => {
            setManagerOpen(true)
            setImportState((current) => ({ ...current, view: "list", error: undefined }))
          }}
        />
        {!nativeFramework ? <button
          type="button"
          className="secondary-button domain-manager-trigger"
          onClick={() => setDomainManagerOpen(true)}
        >
          {t("管理领域", "Manage topics")}
        </button> : null}
        <button
          type="button"
          className="secondary-button appearance-trigger"
          disabled={blogBusy || switchPreparing || publishPreparing || publishOperationActive}
          onClick={() => {
            appearanceGeneration.current += 1
            appearanceSession.current = undefined
            setAppearanceClearError(undefined)
            setAppearanceOpen(true)
          }}
        >
          <Palette size={16} aria-hidden="true" />
          {t("外观", "Appearance")}
        </button>
        <div className="topbar-meta">
          <span className={`status-dot preview-${preview.state}`} />
          {previewLabel[preview.state]}
        </div>
        <WordPressAccess client={api.wordpress} />
      </header>

      {visibilityError ? (
        <div className="global-alert" role="alert" data-note-path={visibilityError.path}>
          <TriangleAlert size={16} aria-hidden="true" />
          <span>
            {visibilityError.title}：{visibilityError.message}
          </span>
        </div>
      ) : null}
      {trashNotice ? (
        <div className="global-alert" role="status">
          <Trash2 size={16} aria-hidden="true" />
          <span>{trashNotice}</span>
          <button type="button" aria-label={t("关闭删除提示", "Dismiss deletion notice")} onClick={() => setTrashNotice(undefined)}>
            ×
          </button>
        </div>
      ) : null}
      {domainsState === "error" ? (
        <div className="global-alert" role="alert">
          <TriangleAlert size={16} aria-hidden="true" />
          <span>{domainError ?? t("无法读取领域列表。", "Could not load topics.")}</span>
          <button type="button" onClick={() => void loadDomains()}>
            {t("重试", "Retry")}
          </button>
        </div>
      ) : null}

      <div
        ref={workspace}
        className={`workspace-grid${compactPanes ? " compact-panes" : ""}`}
        style={
          customPaneSizes
            ? ({
                "--sidebar-width": `${safePaneSizes.sidebar}px`,
                "--editor-width": `${safePaneSizes.editor}px`,
              } as React.CSSProperties)
            : undefined
        }
      >
        <NoteSidebar
          notes={notes}
          domains={domains}
          loadState={notesState}
          message={notesMessage}
          selectedPath={selectedPath}
          onSelect={(path) => void selectNote(path)}
          onCreate={createNote}
          nativeFramework={nativeFramework}
          defaultNoteVisibility={settings?.preferences.defaultNoteVisibility}
          onRetry={() => void loadNotes()}
          focusTarget={postDeleteFocus}
          separator={
            !compactPanes ? (
              <PaneSeparator
                label={t("调整笔记栏宽度", "Resize notes sidebar")}
                value={safePaneSizes.sidebar}
                minimum={MIN_SIDEBAR}
                maximum={Math.max(
                  MIN_SIDEBAR,
                  Math.min(MAX_SIDEBAR, workspaceWidth - safePaneSizes.editor - MIN_PREVIEW),
                )}
                onResize={resizeSidebar}
              />
            ) : undefined
          }
        />

        <section className="editor-pane pane" aria-label="Markdown 编辑器" role="region">
          {!compactPanes ? (
            <PaneSeparator
              label="调整编辑器宽度"
              value={safePaneSizes.editor}
              minimum={MIN_EDITOR}
              maximum={Math.max(
                MIN_EDITOR,
                Math.min(MAX_EDITOR, workspaceWidth - safePaneSizes.sidebar - MIN_PREVIEW),
              )}
              onResize={resizeEditor}
            />
          ) : null}
          <header className="editor-header">
            <div className="path-heading">
              <span className="eyebrow">{t("当前笔记", "Current note")}</span>
              <strong title={selectedNote?.path}>{selectedNote?.path ?? t("尚未选择笔记", "No note selected")}</strong>
              {visibilityNotice && visibilityNotice.path === selectedNote?.path ? (
                <span className="visibility-notice" role="status">
                  {visibilityNotice.messages.map((message) => (
                    <span key={message}>{message}</span>
                  ))}
                </span>
              ) : null}
            </div>
            {selectedNote && (!nativeFramework || supportsNativeArticleManagement(nativeFramework)) ? (
              <div className="editor-actions">
                {!nativeFramework ? <VisibilityMenu
                  value={selectedNote.visibility}
                  disabled={visibilityBusy}
                  onChange={(value) => requestVisibility(selectedNote, value)}
                /> : null}
                <button
                  type="button"
                  className="icon-button danger-icon-button"
                  aria-label={t("删除当前笔记", "Delete current note")}
                  onClick={() => setPendingDelete(selectedNote)}
                >
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              </div>
            ) : null}
          </header>
          <div className="editor-placeholder" data-editor-document={document?.path ?? ""}>
            {selectedNote ? (
              documentError ? (
                <div className="editor-load-error" role="alert">
                  <TriangleAlert size={24} aria-hidden="true" />
                  <strong>{t("无法读取当前笔记", "Could not read the current note")}</strong>
                  <span>{documentError}</span>
                  <button type="button" onClick={() => setDocumentRetry((current) => current + 1)}>
                    重试读取
                  </button>
                </div>
              ) : document ? (
                <MarkdownEditor
                  key={document.path}
                  ref={markdownEditor}
                  document={document}
                  notes={notes}
                  domains={domains}
                  save={api.notes.save}
                  read={() => api.notes.read({ path: document.path })}
                  recovery={{
                    get: () => api.notes.recovery.get({ path: document.path }),
                    write: api.notes.recovery.write,
                    discard: api.notes.recovery.discard,
                  }}
                  images={editorImages}
                  hideImages={Boolean(nativeFramework)}
                  readOnly={switchPreparing}
                  onSaved={(receipt) => {
                    setDocument((current) =>
                      current?.path === receipt.path
                        ? {
                            ...current,
                            mtimeMs: receipt.mtimeMs,
                            contentHash: receipt.contentHash,
                          }
                        : current,
                    )
                    setNotes((current) =>
                      current.map((note) =>
                        note.path === receipt.path
                          ? { ...note, updatedAt: receipt.updatedAt }
                          : note,
                      ),
                    )
                    if (internalFlushCount.current === 0 && receipt.path.startsWith("content/")) {
                      void loadChanges()
                    }
                  }}
                  onSaveStateChange={setSaveStateLabel}
                  onPreviewChange={(markdown) => setLocalPreview({ path: document.path, markdown })}
                  onRevealPreview={requestPreviewNavigation}
                  previewNavigationMessage={previewNavigationMessage}
                />
              ) : (
                <p className="editor-notice">{t("正在载入 Markdown…", "Loading Markdown…")}</p>
              )
            ) : (
              <div className="empty-state">
                <BookOpen size={28} />
                <strong>{t("选择一篇笔记开始写作", "Select a note to start writing")}</strong>
                <span>{nativeFramework ? t("左侧列出文章和草稿。", "Articles and drafts appear on the left.") : t("左侧会同时列出公开和私密内容。", "Public and private notes appear on the left.")}</span>
              </div>
            )}
          </div>
        </section>

        <PreviewPane
          note={selectedNote}
          markdown={previewMarkdown}
          preview={preview}
          nativeFramework={nativeFramework}
          onStartPreview={() => void startPreview()}
          publicWebsiteUrl={publicWebsiteUrl}
          onLoadHistory={loadHistory}
          onCancelHistory={cancelHistory}
          onOpenHistoryLink={openHistoryLink}
          onClearPublicCache={async () => {
            const result = await api.history.clearCache?.()
            if (result && !result.ok) throw new Error(result.error.message)
          }}
          navigation={previewNavigation}
          onNavigationResult={reportPreviewNavigation}
          onRevealExactPreview={revealInExactPreview}
        />
      </div>

      <footer className="statusbar" aria-label={t("发布状态", "Publishing status")}>
        {settings ? (
          <button
            type="button"
            className="settings-trigger"
            title={updateAvailable ? t("有可用的软件更新", "A software update is available") : t("设置", "Settings")}
            onClick={() => setSettingsOpen(true)}
          >
            <Settings2 size={15} aria-hidden="true" />
            {t("设置", "Settings")}
            {updateAvailable ? (
              <span className="settings-update-dot" role="img" aria-label={t("有可用更新", "Update available")} />
            ) : null}
          </button>
        ) : null}
        <div className="status-live" role="status" aria-live="polite" aria-label={t("发布状态", "Publishing status")}>
          <div className="status-item">
            <Check size={14} aria-hidden="true" />
            <span>{displayedSaveState}</span>
          </div>
          <div className="status-item">
            {preview.state === "starting" || preview.state === "building" ? (
              <LoaderCircle className="spin" size={14} aria-hidden="true" />
            ) : (
              <Eye size={14} aria-hidden="true" />
            )}
            <span>{previewLabel[preview.state]}</span>
          </div>
          {nativeFramework ? <div className="status-item">
            <span>{nativeBlogFrameworkNames[nativeFramework]} · {t("使用原有流程发布", "Use the project's publishing workflow")}</span>
          </div> : <div
            className="status-item publish-summary"
            title={publishProgress?.message ?? publishMessage}
          >
            <GitBranch size={14} aria-hidden="true" />
            <span>{t("可发布变化：", "Publishable changes: ")}{changeCount === undefined ? t("暂不可用", "Unavailable") : changeCount}</span>
            <small>{publishProgress?.message ?? publishMessage}</small>
            {(publishProgress?.message ?? publishMessage) ? (
              <button
                ref={statusMoreButton}
                type="button"
                className="status-more-button"
                aria-label={t("显示完整状态", "Show full status")}
                aria-expanded={statusDetailOpen}
                onClick={() => setStatusDetailOpen((open) => !open)}
              >
                ...
              </button>
            ) : null}
            {publishActionsUrl ? (
              <button
                className="publish-actions-link"
                type="button"
                onClick={() => {
                  const linkGeneration = publishDeploymentGeneration.current
                  void openHistoryLink(publishActionsUrl).catch((error: unknown) => {
                    if (
                      !appMounted.current ||
                      linkGeneration !== publishDeploymentGeneration.current
                    ) {
                      return
                    }
                    const failureMessage =
                      error instanceof Error ? error.message : "无法打开 Actions 链接。"
                    setPublishProgress((current) => {
                      if (!current || current.message.includes(failureMessage)) return current
                      return { ...current, message: `${current.message} ${failureMessage}` }
                    })
                  })
                }}
              >
                {t("查看 Actions", "View Actions")}
              </button>
            ) : null}
          </div>}
        </div>
        {statusDetailOpen && (publishProgress?.message ?? publishMessage) ? (
          <div
            ref={statusDetailPopover}
            className="status-detail-popover"
            role="dialog"
            aria-label={t("完整状态信息", "Full status details")}
          >
            <div className="status-detail-header">
              <strong>{t("完整状态", "Full status")}</strong>
              <button
                type="button"
                className="status-detail-close"
                onClick={() => setStatusDetailOpen(false)}
              >
                {t("收起", "Collapse")}
              </button>
            </div>
            <p className="status-detail-message">{publishProgress?.message ?? publishMessage}</p>
            <div className="status-detail-meta">
              <span>{t("保存：", "Save: ")}{displayedSaveState}</span>
              <span>{t("预览：", "Preview: ")}{previewLabel[preview.state]}</span>
              <span>{t("可发布变化：", "Publishable changes: ")}{changeCount === undefined ? t("暂不可用", "Unavailable") : changeCount}</span>
            </div>
          </div>
        ) : null}
        {!nativeFramework ? <button
          className="publish-button"
          type="button"
          aria-describedby={
            changeReviewState === "error" ? "publish-review-unavailable" : undefined
          }
          onClick={() => {
            publishAttempt.current += 1
            pendingPublishRequest.current = undefined
            setPublishSubmitError(undefined)
            setChangeReviewOpen(true)
            void loadChanges()
          }}
        >
          {t("检查并发布", "Review and publish")}
        </button> : null}
        {!nativeFramework ? <span id="publish-review-unavailable" className="sr-only">
          {changeReviewState === "error" ? publishMessage : t("发布检查可用。", "Publication review is available.")}
        </span> : null}
      </footer>

      {settingsOpen ? <ConnectedSettingsDialog onClose={() => setSettingsOpen(false)} /> : null}

      {changeReviewOpen ? (
        <PublishReview
          state={changeReviewState}
          review={changeReview}
          error={changeReviewState === "error" ? publishMessage : undefined}
          refreshError={changeRefreshError}
          submitError={publishSubmitError}
          onClose={() => {
            publishAttempt.current += 1
            pendingPublishRequest.current = undefined
            setPublishSubmitError(undefined)
            setChangeReviewOpen(false)
          }}
          onRefresh={() => {
            publishAttempt.current += 1
            void loadChanges()
          }}
          onClearSubmitError={() => {
            publishAttempt.current += 1
            pendingPublishRequest.current = undefined
            setPublishSubmitError(undefined)
            setPublishProgress(undefined)
            setPublishMessage(statusMessageForReview(changeReview))
          }}
          onPublish={async (changeGroupIds) => {
            cancelPublishDeployment()
            setPublishProgress(undefined)
            setPublishActionsUrl(undefined)
            const attempt = ++publishAttempt.current
            setPublishPreparing(true)
            try {
              const saved = await flushEditorBeforeMutation()
              if (attempt !== publishAttempt.current) return
              if (!saved) {
                showPublishError(
                  {
                    code: "INTERNAL_ERROR",
                    message: "当前笔记保存失败，未开始发布。",
                  },
                  "当前笔记保存失败，未开始发布。",
                )
                return
              }
              const request: PublishRequest = Object.freeze({
                changeGroupIds: Object.freeze([...changeGroupIds]),
              })
              pendingPublishRequest.current = request
              changesRequest.current += 1
              publishStatusGeneration.current += 1
              setPublishOperationActive(true)
              const result = await api.publish.start(request)
              if (!result.ok) void refreshPublishStatus()
              if (attempt !== publishAttempt.current) return
              if (!result.ok) {
                showPublishError(result.error, "无法开始发布。")
                if (!hasChangeReview.current) void loadChanges()
                return
              }
              pendingPublishRequest.current = undefined
              setPublishSubmitError(undefined)
              setPublishMessage("正在验证所选公开变化…")
              setChangeReviewOpen(false)
            } catch (error) {
              void refreshPublishStatus()
              if (attempt !== publishAttempt.current) return
              showUnexpectedPublishError(error, "无法开始发布。")
            } finally {
              if (appMounted.current) setPublishPreparing(false)
            }
          }}
          onRepairAndPublish={async () => {
            const request = pendingPublishRequest.current
            if (!request) return
            cancelPublishDeployment()
            setPublishProgress(undefined)
            setPublishActionsUrl(undefined)
            const attempt = ++publishAttempt.current
            setPublishPreparing(true)
            try {
              const repaired = await api.publish.repairBranch()
              if (attempt !== publishAttempt.current) return
              if (!repaired.ok) {
                showPublishError(repaired.error, "无法安全切换到 main。")
                return
              }
              publishStatusGeneration.current += 1
              setPublishOperationActive(true)
              const retried = await api.publish.start(request)
              if (!retried.ok) void refreshPublishStatus()
              if (attempt !== publishAttempt.current) return
              if (!retried.ok) {
                showPublishError(retried.error, "无法继续发布。")
                return
              }
              pendingPublishRequest.current = undefined
              setPublishSubmitError(undefined)
              setPublishMessage("正在验证所选公开变化…")
              setChangeReviewOpen(false)
            } catch (error) {
              void refreshPublishStatus()
              if (attempt !== publishAttempt.current) return
              showUnexpectedPublishError(error, "无法安全切换分支并继续发布。")
            } finally {
              if (appMounted.current) setPublishPreparing(false)
            }
          }}
        />
      ) : null}

      {pendingVisibility ? (
        <ModalShell
          labelId="private-confirm-title"
          className="new-note-dialog visibility-confirm-dialog"
          initialFocus={confirmationCancel}
          onClose={() => setPendingVisibility(undefined)}
        >
          <header>
            <h2 id="private-confirm-title">确认设为私密</h2>
          </header>
          <div className="visibility-confirm-copy">
            <p>若已上线，当前在线副本要等发布下架</p>
            <p>Git 历史可能仍可见</p>
            <small>如果这篇笔记从未发布，上述在线与历史提醒可能不适用。</small>
          </div>
          <div className="dialog-actions">
            <button
              ref={confirmationCancel}
              type="button"
              className="secondary-button"
              onClick={() => setPendingVisibility(undefined)}
            >
              取消
            </button>
            <button
              type="button"
              className="primary-button warning-button"
              onClick={() => {
                const pending = pendingVisibility
                setPendingVisibility(undefined)
                void changeVisibility(pending.note, pending.visibility)
              }}
            >
              确认设为私密
            </button>
          </div>
        </ModalShell>
      ) : null}
      {pendingDelete ? (
        <DeleteNoteDialog
          note={pendingDelete}
          native={Boolean(nativeFramework)}
          onClose={() => setPendingDelete(undefined)}
          onDelete={() => deleteNote(pendingDelete)}
          onDeleted={() => {
            setPendingDelete(undefined)
            requestAnimationFrame(() => postDeleteFocus.current?.focus())
          }}
        />
      ) : null}
      {domainManagerOpen ? (
        <DomainManager
          domains={domains}
          onClose={() => setDomainManagerOpen(false)}
          onCreate={(request: DomainCreateRequest) =>
            applyDomainMutation(() => api.domains.create(request))
          }
          onRename={(request: DomainRenameRequest) =>
            applyDomainMutation(() => api.domains.rename(request))
          }
          onUpdateMetadata={(request: DomainUpdateMetadataRequest) =>
            applyDomainMutation(() => api.domains.updateMetadata(request), false)
          }
          onRemove={(request: DomainRemoveRequest) =>
            applyDomainMutation(() => api.domains.remove(request))
          }
        />
      ) : null}
      {appearanceOpen ? (
        <AppearanceDesigner
          api={appearanceApi}
          previewUrl={preview.lastSuccessfulUrl ?? preview.url}
          externalError={appearanceClearError}
          onClose={() => {
            appearanceGeneration.current += 1
            appearanceSession.current = undefined
            setAppearanceClearError(undefined)
            setAppearanceOpen(false)
          }}
          onChanged={() => appearanceChanged(renderedAppearanceGeneration)}
        />
      ) : null}
      <BlogManager
        open={managerOpen}
        registry={registry}
        importState={importState}
        onClose={() => setManagerOpen(false)}
        onChooseLocal={chooseLocalBlog}
        onAddLocal={addLocalBlog}
        onCreateLocal={api.blogs.createLocal ? async (request) => {
          let created = false
          await runBlogOperation(async () => {
            const receipt = await createRegisteredBlog(api, request)
            if (!receipt || !appMounted.current) return
            ++registryRequest.current
            setRegistry(receipt.registry)
            created = true
          })
          return created
        } : undefined}
        onClone={cloneBlog}
        onInstall={installBlog}
        onRename={(id, name) => updateRegistry(() => api.blogs.rename({ id, name }))}
        onOpenLink={openBlogLink}
        onUpdateWebsite={updateBlogWebsite}
        onOpenFolder={(id) => {
          void runBlogOperation(async () => {
            const result = await api.blogs.openFolder({ id })
            if (!result.ok) throw new Error(result.error.message)
          })
        }}
        onRemove={(id) => updateRegistry(() => api.blogs.remove({ id }))}
        onSwitch={switchBlog}
        onCancelImport={() => {
          void api.blogs
            .cancelImport()
            .then((result) => {
              if (!result.ok && appMounted.current) {
                setImportState((current) => ({ ...current, error: result.error.message }))
              }
            })
            .catch((failure: unknown) => {
              if (appMounted.current) {
                setImportState((current) => ({
                  ...current,
                  error: failure instanceof Error ? failure.message : "无法取消导入。",
                }))
              }
            })
        }}
      />
    </main>
  )
}

function PublisherStartup({
  api,
  registry,
}: {
  readonly api: GardenApi
  readonly registry: BlogRegistryView
}): React.JSX.Element {
  const settings = useAppSettings()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [safety, setSafety] = useState<WorkspaceInspection>()
  const [inspection, setInspection] = useState<WorkspaceInspection>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [diagnosticsDismissed, setDiagnosticsDismissed] = useState(false)
  const [retryNotice, setRetryNotice] = useState<string>()
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const inspectDiagnostics = useCallback(
    async (afterRetry = false): Promise<void> => {
      setBusy(true)
      setError(undefined)
      setRetryNotice(undefined)
      try {
        const result = await api.workspace.inspect()
        if (!mounted.current) return
        if (!result.ok) {
          setError(messageFor(result.error, "无法完成启动检查。"))
          setInspection(undefined)
        } else {
          setInspection(result.value)
          if (afterRetry) {
            setRetryNotice(
              result.value.issues.some((issue) => issue.code === "PREVIEW_PORT_UNAVAILABLE")
                ? "重新检查完成：预览端口仍被占用。"
                : undefined,
            )
          }
        }
      } catch (failure) {
        if (mounted.current)
          setError(failure instanceof Error ? failure.message : "无法完成启动检查。")
      } finally {
        if (mounted.current) setBusy(false)
      }
    },
    [api],
  )

  const inspectSafety = useCallback(async (): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      const result = await api.workspace.inspectSafety()
      if (!mounted.current) return
      if (!result.ok) {
        setError(messageFor(result.error, "无法完成本地安全检查。"))
        setSafety(undefined)
        return
      }
      setSafety(result.value)
      if (result.value.capabilities.files) void inspectDiagnostics()
    } catch (failure) {
      if (mounted.current)
        setError(failure instanceof Error ? failure.message : "无法完成本地安全检查。")
    } finally {
      if (mounted.current) setBusy(false)
    }
  }, [api, inspectDiagnostics])

  useEffect(() => {
    void inspectSafety()
  }, [inspectSafety])
  const editorAvailable = safety?.capabilities.files === true
  useEffect(() => {
    if (editorAvailable) return
    return api.lifecycle.onBeforeClose(({ requestId }) => {
      void api.lifecycle.acknowledgeClose({ requestId, success: true })
    })
  }, [api, editorAvailable])
  if (safety?.capabilities.files) {
    return (
      <>
        {(inspection?.ok === false || error) && !diagnosticsDismissed ? (
          <FirstRun
            compact
            inspection={inspection}
            busy={busy}
            error={error}
            status={retryNotice}
            onClose={() => setDiagnosticsDismissed(true)}
            onRetry={() => void inspectDiagnostics(true)}
            onRepair={async (action: WorkspaceRepairAction) => {
              setBusy(true)
              setError(undefined)
              try {
                const result = await api.workspace.repair({ action })
                if (!result.ok) throw new Error(messageFor(result.error, "无法修复仓库依赖。"))
                await inspectDiagnostics()
              } catch (failure) {
                if (mounted.current)
                  setError(failure instanceof Error ? failure.message : "无法修复仓库依赖。")
              } finally {
                if (mounted.current) setBusy(false)
              }
            }}
          />
        ) : null}
        <PublisherApp
          api={api}
          initialRegistry={registry}
          diagnosticsReady={inspection?.ok === true}
          nativeFramework={safety.capabilities.framework}
        />
      </>
    )
  }
  if (settingsOpen && settings) return <ConnectedSettingsDialog onClose={() => setSettingsOpen(false)} />
  return (
    <FirstRun
      inspection={safety}
      busy={busy}
      error={error}
      onOpenSettings={settings ? () => setSettingsOpen(true) : undefined}
      onRetry={() => void inspectSafety()}
      onRepair={async (action: WorkspaceRepairAction) => {
        setBusy(true)
        setError(undefined)
        try {
          const result = await api.workspace.repair({ action })
          if (!result.ok) throw new Error(messageFor(result.error, "无法修复仓库依赖。"))
          await inspectSafety()
        } catch (failure) {
          if (mounted.current)
            setError(failure instanceof Error ? failure.message : "无法修复仓库依赖。")
        } finally {
          if (mounted.current) setBusy(false)
        }
      }}
    />
  )
}

async function createRegisteredBlog(api: GardenApi, request: BlogCreateLocalRequest) {
  const result = await api.blogs.createLocal?.(request)
  if (!result) throw new Error("本地新建博客暂不可用。")
  if (!result.ok) {
    if (result.error.code === "BLOG_DESTINATION_EXISTS") {
      throw new Error("保存位置已有同名文件夹。请换一个文件夹名或保存位置。")
    }
    if (result.error.code === "BLOG_DESTINATION_INVALID") {
      throw new Error("无法使用选中的保存位置。请选择可写入的文件夹。")
    }
    if (result.error.code === "INVALID_INPUT") {
      throw new Error("请检查显示名称和英文文件夹名。文件夹名不能使用 Windows 保留名称。")
    }
    throw new Error(result.error.message)
  }
  return result.value
}

async function createAndOpenLocalBlog(
  api: GardenApi,
  request: BlogCreateLocalRequest,
  onRegistered: (registry: BlogRegistryView) => void,
): Promise<boolean> {
  const receipt = await createRegisteredBlog(api, request)
  if (!receipt) return false
  onRegistered(receipt.registry)
  const switched = await api.blogs.switch({ id: receipt.id, editorSaved: true })
  if (!switched.ok) throw new Error(switched.error.message)
  return true
}

function BlogRecovery({
  api,
  initialRegistry,
}: {
  readonly api: GardenApi
  readonly initialRegistry: BlogRegistryView
}): React.JSX.Element {
  const settings = useAppSettings()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [registry, setRegistry] = useState(initialRegistry)
  const [wordpressOpen, setWordPressOpen] = useState(false)
  const [importState, setImportState] = useState<BlogImportUiState>({
    view: "list",
    busy: false,
    error: "当前博客文件夹不可用。请选择它现在所在的文件夹。",
  })
  const busy = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(
    () =>
      api.lifecycle.onBeforeClose(({ requestId }) => {
        void api.lifecycle.acknowledgeClose({ requestId, success: true })
      }),
    [api],
  )

  const run = async (operation: () => Promise<void>): Promise<void> => {
    if (busy.current) return
    busy.current = true
    setImportState((current) => ({ ...current, busy: true, error: undefined }))
    await operation()
      .catch((failure: unknown) => {
        if (mounted.current) {
          setImportState((current) => ({
            ...current,
            error: failure instanceof Error ? failure.message : "博客恢复失败，请重试。",
          }))
        }
      })
      .finally(() => {
        busy.current = false
        if (mounted.current) setImportState((current) => ({ ...current, busy: false }))
      })
  }

  const chooseLocal = (): void => {
    setImportState((current) => ({
      ...current,
      view: "local",
      localSelection: undefined,
      error: undefined,
    }))
    run(async () => {
      const result = await api.blogs.chooseLocal()
      if (!result.ok) throw new Error(result.error.message)
      if (mounted.current && result.value) {
        setImportState((current) => ({ ...current, localSelection: result.value }))
      }
    })
  }

  const activeId = registry.activeBlogId
  const switchBlog = (id: string): void => {
    run(async () => {
      const result = await api.blogs.switch({ id, editorSaved: true })
      if (!result.ok) throw new Error(result.error.message)
    })
  }
  if (wordpressOpen && api.wordpress) {
    return <WordPressManager client={api.wordpress} onClose={() => setWordPressOpen(false)} />
  }
  if (settingsOpen && settings) return <ConnectedSettingsDialog onClose={() => setSettingsOpen(false)} />
  return (
    <main className="first-run-shell">
      <BlogManager
        open
        registry={registry}
        importState={importState}
        recoveryBlogId={activeId}
        onOpenSettings={settings ? () => setSettingsOpen(true) : undefined}
        onOpenWordPress={api.wordpress ? () => setWordPressOpen(true) : undefined}
        onOpenLink={(id, kind) =>
          run(async () => {
            const result = await api.blogs.openLink({ id, kind })
            if (!result.ok) throw new Error(result.error.message)
          })
        }
        onUpdateWebsite={(id, websiteUrl) =>
          run(async () => {
            const result = await api.blogs.updateWebsite({ id, websiteUrl })
            if (!result.ok) throw new Error(result.error.message)
            if (mounted.current) setRegistry(result.value)
          })
        }
        onClose={() => undefined}
        onChooseLocal={chooseLocal}
        onAddLocal={() => undefined}
        onCreateLocal={api.blogs.createLocal ? async (request) => {
          let opened = false
          await run(async () => {
            opened = await createAndOpenLocalBlog(api, request, (updated) => {
              if (mounted.current) setRegistry(updated)
            })
          })
          return opened
        } : undefined}
        onClone={() => undefined}
        onInstall={(path) =>
          run(async () => {
            const result = await api.blogs.install({ path })
            if (!result.ok) throw new Error(result.error.message)
            if (!result.value.valid) throw new Error(result.value.message)
            if (mounted.current) {
              setImportState((current) => ({
                ...current,
                localSelection: { path, inspection: result.value },
              }))
            }
          })
        }
        onRename={(id, name) =>
          run(async () => {
            const result = await api.blogs.rename({ id, name })
            if (!result.ok) throw new Error(result.error.message)
            if (mounted.current) setRegistry(result.value)
          })
        }
        onOpenFolder={(id) =>
          run(async () => {
            const result = await api.blogs.openFolder({ id })
            if (!result.ok) throw new Error(result.error.message)
          })
        }
        onRemove={(id) =>
          run(async () => {
            const result = await api.blogs.remove({ id })
            if (!result.ok) throw new Error(result.error.message)
            if (mounted.current) setRegistry(result.value)
          })
        }
        onSwitch={switchBlog}
        onRelocate={(id, path) =>
          run(async () => {
            const relocated = await api.blogs.relocate({ id, path })
            if (!relocated.ok) throw new Error(relocated.error.message)
            if (mounted.current) setRegistry(relocated.value)
            const switched = await api.blogs.switch({ id, editorSaved: true })
            if (!switched.ok) throw new Error(switched.error.message)
          })
        }
      />
    </main>
  )
}

function CorruptRegistryRecovery({
  api,
  error,
  onRetry,
}: {
  readonly api: GardenApi
  readonly error: string
  readonly onRetry: () => void
}): React.JSX.Element {
  const settings = useAppSettings()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [wordpressOpen, setWordPressOpen] = useState(false)
  const [importState, setImportState] = useState<BlogImportUiState>({
    view: "local",
    busy: false,
    error,
  })
  const busy = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(
    () =>
      api.lifecycle.onBeforeClose(({ requestId }) => {
        void api.lifecycle.acknowledgeClose({ requestId, success: true })
      }),
    [api],
  )

  const run = async (operation: () => Promise<void>): Promise<void> => {
    if (busy.current) return
    busy.current = true
    setImportState((current) => ({ ...current, busy: true, error: undefined }))
    await operation()
      .catch((failure: unknown) => {
        if (mounted.current) {
          setImportState((current) => ({
            ...current,
            error: failure instanceof Error ? failure.message : "博客恢复失败，请重试。",
          }))
        }
      })
      .finally(() => {
        busy.current = false
        if (mounted.current) setImportState((current) => ({ ...current, busy: false }))
      })
  }

  const chooseLocal = (): void => {
    run(async () => {
      const result = await api.blogs.chooseLocal()
      if (!result.ok) throw new Error(result.error.message)
      if (mounted.current && result.value) {
        setImportState((current) => ({ ...current, localSelection: result.value }))
      }
    })
  }

  const [registry, setRegistry] = useState<BlogRegistryView>({
    version: 1,
    activeBlogId: "00000000-0000-4000-8000-000000000000",
    blogs: [],
  })
  if (wordpressOpen && api.wordpress) {
    return <WordPressManager client={api.wordpress} onClose={() => setWordPressOpen(false)} />
  }
  if (settingsOpen && settings) return <ConnectedSettingsDialog onClose={() => setSettingsOpen(false)} />
  return (
    <main className="first-run-shell">
      <BlogManager
        open
        registry={registry}
        importState={importState}
        registryRecovery
        onOpenSettings={settings ? () => setSettingsOpen(true) : undefined}
        onOpenWordPress={api.wordpress ? () => setWordPressOpen(true) : undefined}
        onOpenLink={() => undefined}
        onUpdateWebsite={() => undefined}
        onRetryRecovery={onRetry}
        onClose={() => undefined}
        onChooseLocal={chooseLocal}
        onCreateLocal={api.blogs.createLocal ? async (request) => {
          let opened = false
          await run(async () => {
            opened = await createAndOpenLocalBlog(api, request, (updated) => {
              if (mounted.current) setRegistry(updated)
            })
          })
          return opened
        } : undefined}
        onAddLocal={(request) =>
          run(async () => {
            const recovered = await api.blogs.recoverLocal(request)
            if (!recovered.ok) throw new Error(recovered.error.message)
            const switched = await api.blogs.switch({
              id: recovered.value.activeBlogId,
              editorSaved: true,
            })
            if (!switched.ok) throw new Error(switched.error.message)
          })
        }
        onClone={() => undefined}
        onInstall={(path) =>
          run(async () => {
            const result = await api.blogs.install({ path })
            if (!result.ok) throw new Error(result.error.message)
            if (!result.value.valid) throw new Error(result.value.message)
            if (mounted.current) {
              setImportState((current) => ({
                ...current,
                localSelection: { path, inspection: result.value },
              }))
            }
          })
        }
        onRename={() => undefined}
        onOpenFolder={() => undefined}
        onRemove={() => undefined}
        onSwitch={() => undefined}
      />
    </main>
  )
}

function BlogStartup({ api }: { readonly api: GardenApi }): React.JSX.Element {
  const t = useUiText()
  const [registry, setRegistry] = useState<BlogRegistryStatus>()
  const [error, setError] = useState<string>()
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    setRegistry(undefined)
    setError(undefined)
    void api.blogs
      .list()
      .then((result) => {
        if (!active) return
        if (result.ok) setRegistry(result.value)
        else setError(result.error.message)
      })
      .catch((failure: unknown) => {
        if (active) setError(failure instanceof Error ? failure.message : "无法读取博客列表。")
      })
    return () => {
      active = false
    }
  }, [api, attempt])

  if (error) {
    return (
      <CorruptRegistryRecovery
        api={api}
        error={error}
        onRetry={() => setAttempt((value) => value + 1)}
      />
    )
  }
  if (!registry) {
    return (
      <main className="first-run-shell">
        <section className="first-run-card" role="status" aria-label={t("正在载入博客", "Loading blogs")}>
          <p>{t("正在载入博客…", "Loading blogs…")}</p>
        </section>
      </main>
    )
  }
  if (registry.activeAvailability === "unavailable") {
    return <BlogRecovery api={api} initialRegistry={registry} />
  }
  return <PublisherStartup api={api} registry={registry} />
}

export function App(): React.JSX.Element {
  if (!window.garden) {
    return (
      <main className="app-shell bridge-unavailable">
        <header className="topbar">
          <div className="brand-mark" aria-hidden="true">
            <BookOpen size={18} />
          </div>
          <div>
            <p className="eyebrow">个人知识花园</p>
            <h1>~/Knowledge Garden</h1>
          </div>
        </header>
        <div className="workspace-grid">
          <nav className="sidebar pane" aria-label="笔记">
            <div className="empty-state">
              <strong>笔记服务不可用</strong>
              <span>安全桥接未载入，请重新启动应用。</span>
            </div>
          </nav>
          <section className="editor-pane pane" aria-label="Markdown 编辑器" role="region">
            <div className="empty-state">
              <strong>Markdown 编辑器</strong>
              <span>等待安全桥接恢复。</span>
            </div>
          </section>
          <section className="preview-pane pane" aria-label="本地预览" role="region">
            <div className="empty-state">
              <strong>本地预览</strong>
              <span>当前无法启动 Quartz 预览。</span>
            </div>
          </section>
        </div>
        <footer className="statusbar" role="status" aria-label="发布状态">
          安全桥接不可用，未执行任何操作。
        </footer>
      </main>
    )
  }
  return (
    <AppSettingsProvider api={window.garden.settings}>
      <BlogStartup api={window.garden} />
    </AppSettingsProvider>
  )
}
