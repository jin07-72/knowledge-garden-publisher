import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  startCompletion,
} from "@codemirror/autocomplete"
import { defaultKeymap, history, historyKeymap, redo, undo } from "@codemirror/commands"
import { markdown } from "@codemirror/lang-markdown"
import { openSearchPanel, searchKeymap } from "@codemirror/search"
import { Annotation, Compartment, EditorState } from "@codemirror/state"
import { EditorView, keymap } from "@codemirror/view"
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import type {
  GardenApi,
  IpcResult,
  DomainSummary,
  NoteDocument,
  NoteRecovery,
  NoteRecoveryDiscardRequest,
  NoteRecoveryReceipt,
  NoteRecoveryWriteRequest,
  NoteSaveRequest,
  NoteSummary,
  NoteWriteReceipt,
} from "../../../shared/contracts"
import { wikiCompletion } from "../editor/wikiCompletion"
import { useAutosave } from "../hooks/useAutosave"
import { useUiText } from "../uiLanguage"
import { ModalShell } from "./ModalShell"
import { ImageLibrary } from "./ImageLibrary"

const programmaticReplace = Annotation.define<boolean>()
const compareMaximumBytes = 64 * 1024
const compareMaximumLines = 500

type EditorMessage = string | readonly [chinese: string, english: string]

export function boundedLines(markdown: string): { lines: readonly string[]; truncated: boolean } {
  const lines: string[] = []
  let bytes = 0
  let start = 0
  let index = 0
  let lineBytes = 0
  while (index <= markdown.length) {
    if (lines.length >= compareMaximumLines) return { lines, truncated: true }
    const atEnd = index === markdown.length
    const unit = atEnd ? 10 : markdown.charCodeAt(index)
    if (unit === 10) {
      if (bytes + lineBytes + 1 > compareMaximumBytes) return { lines, truncated: true }
      const contentEnd = index > start && markdown.charCodeAt(index - 1) === 13 ? index - 1 : index
      lines.push(markdown.slice(start, contentEnd))
      bytes += lineBytes + 1
      if (atEnd) return { lines, truncated: false }
      index += 1
      start = index
      lineBytes = 0
      continue
    }
    if (unit === 13 && markdown.charCodeAt(index + 1) === 10) {
      index += 1
      continue
    }
    let unitBytes: number
    let width = 1
    if (unit <= 0x7f) unitBytes = 1
    else if (unit <= 0x7ff) unitBytes = 2
    else if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = markdown.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        unitBytes = 4
        width = 2
      } else unitBytes = 3
    } else unitBytes = 3
    if (bytes + lineBytes + unitBytes + 1 > compareMaximumBytes) return { lines, truncated: true }
    lineBytes += unitBytes
    index += width
  }
  return { lines, truncated: false }
}

function Comparison({
  left,
  right,
  leftLabel,
  rightLabel,
}: {
  readonly left: string
  readonly right: string
  readonly leftLabel: string
  readonly rightLabel: string
}): React.JSX.Element {
  const t = useUiText()
  const leftPreview = boundedLines(left)
  const rightPreview = boundedLines(right)
  const lineCount = Math.max(leftPreview.lines.length, rightPreview.lines.length)
  const column = (lines: readonly string[], other: readonly string[], label: string) => (
    <pre aria-label={label}>
      {Array.from({ length: lineCount }, (_, index) => {
        const line = lines[index] ?? ""
        return line === (other[index] ?? "") ? (
          <span key={index}>
            {line}
            {"\n"}
          </span>
        ) : (
          <mark key={index}>
            {line}
            {"\n"}
          </mark>
        )
      })}
    </pre>
  )
  return (
    <>
      <div className="compare-columns">
        {column(leftPreview.lines, rightPreview.lines, leftLabel)}
        {column(rightPreview.lines, leftPreview.lines, rightLabel)}
      </div>
      {leftPreview.truncated || rightPreview.truncated ? (
        <p role="status">{t("比较内容过大，仅显示前 500 行或 64 KiB。", "The comparison shows up to the first 500 lines or 64 KiB.")}</p>
      ) : null}
    </>
  )
}

export interface MarkdownEditorHandle {
  flush(): Promise<boolean>
  flushSave(): Promise<boolean>
  currentMarkdown(): string
}

interface RecoveryPort {
  get(): Promise<IpcResult<NoteRecovery | undefined>>
  write(request: NoteRecoveryWriteRequest): Promise<IpcResult<NoteRecoveryReceipt>>
  discard(request: NoteRecoveryDiscardRequest): Promise<IpcResult<void>>
}

export const MarkdownEditor = forwardRef<
  MarkdownEditorHandle,
  {
    readonly document: NoteDocument
    readonly notes: readonly NoteSummary[]
    readonly domains?: readonly DomainSummary[]
    readonly save: (request: NoteSaveRequest) => Promise<IpcResult<NoteWriteReceipt>>
    readonly read: () => Promise<IpcResult<NoteDocument>>
    readonly recovery: RecoveryPort
    readonly images: GardenApi["images"]
    readonly hideImages?: boolean
    readonly readOnly?: boolean
    readonly onSaved?: (receipt: NoteWriteReceipt) => void
    readonly onSaveStateChange?: (label: string) => void
    readonly onPreviewChange?: (markdown: string) => void
    readonly onRevealPreview?: (selection: {
      readonly text: string
      readonly positionRatio: number
    }) => void
    readonly previewNavigationMessage?: string
  }
>(function MarkdownEditor(
  {
    document,
    notes,
    domains = [],
    save,
    read,
    recovery,
    images,
    hideImages,
    readOnly = false,
    onSaved,
    onSaveStateChange,
    onPreviewChange,
    onRevealPreview,
    previewNavigationMessage,
  },
  ref,
) {
  const t = useUiText()
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView | undefined>(undefined)
  const completion = useRef(new Compartment())
  const editing = useRef(new Compartment())
  const mounted = useRef(true)
  const recoveryReady = useRef(false)
  const recoveryWritesEnabled = useRef(false)
  const reloadPending = useRef(false)
  const switchReadOnly = useRef(readOnly)
  switchReadOnly.current = readOnly
  const refreshWritable = useRef<() => void>(() => undefined)
  const retryRecoveryLoad = useRef<() => void>(() => undefined)
  const previewChange = useRef(onPreviewChange)
  const previewTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => {
    previewChange.current = onPreviewChange
  }, [onPreviewChange])
  useEffect(
    () => () => {
      if (previewTimer.current) clearTimeout(previewTimer.current)
    },
    [],
  )
  const [recoveryPrompt, setRecoveryPrompt] = useState<NoteRecovery>()
  const [recoveryLoadError, setRecoveryLoadError] = useState<EditorMessage>()
  const [unknownRecoveryWarning, setUnknownRecoveryWarning] = useState(false)
  const [maintenanceRecovery, setMaintenanceRecovery] = useState<NoteRecovery>()
  const [maintenanceWarning, setMaintenanceWarning] = useState<EditorMessage>()
  const [external, setExternal] = useState<NoteDocument>()
  const [comparisonOpen, setComparisonOpen] = useState(false)
  const [recoveryComparisonOpen, setRecoveryComparisonOpen] = useState(false)
  const [confirmStaleRecovery, setConfirmStaleRecovery] = useState(false)
  const [readError, setReadError] = useState<EditorMessage>()
  const [recoveryActionError, setRecoveryActionError] = useState<EditorMessage>()
  const [imageLibraryPath, setImageLibraryPath] = useState<string>()
  const [editorWritable, setEditorWritable] = useState(false)
  const [previewSelectionRequired, setPreviewSelectionRequired] = useState(false)
  const previewSelectionMessage = previewSelectionRequired ? t("请先选择要定位的文字", "Select text to locate in the preview") : undefined
  const displayMessage = (message: EditorMessage): string => typeof message === "string" ? message : t(...message)
  const autosave = useAutosave({
    document,
    save,
    writeRecovery: (request) =>
      recoveryWritesEnabled.current
        ? recovery.write(request)
        : Promise.resolve({
            ok: false,
            error: {
              code: "RECOVERY_INVALID" as const,
              message: "Recovery state is not ready.",
            },
          }),
    discardRecovery: (contentHash) => recovery.discard({ path: document.path, contentHash }),
    onSaved,
  })
  const autosaveRef = useRef(autosave)
  autosaveRef.current = autosave

  useImperativeHandle(
    ref,
    () => ({
      flush: () => (reloadPending.current ? Promise.resolve(false) : autosaveRef.current.flush()),
      flushSave: () =>
        reloadPending.current ? Promise.resolve(false) : autosaveRef.current.flush(),
      currentMarkdown: () => editor.current?.state.sliceDoc() ?? document.markdown,
    }),
    [],
  )

  useEffect(() => {
    mounted.current = true
    const view = new EditorView({
      parent: host.current ?? undefined,
      state: EditorState.create({
        doc: document.markdown,
        extensions: [
          markdown(),
          EditorState.lineSeparator.of(document.markdown.includes("\r\n") ? "\r\n" : "\n"),
          history(),
          closeBrackets(),
          keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, ...searchKeymap]),
          completion.current.of(
            autocompletion({
              override: [
                wikiCompletion(
                  notes,
                  document.path.split("/")[1] as NoteSummary["domain"],
                  domains,
                ),
              ],
              activateOnTyping: true,
            }),
          ),
          editing.current.of([EditorState.readOnly.of(true), EditorView.editable.of(false)]),
          EditorState.transactionFilter.of((transaction) => {
            if (!transaction.docChanged) return transaction
            if (switchReadOnly.current) return []
            return (!recoveryReady.current || reloadPending.current) &&
              !transaction.annotation(programmaticReplace)
              ? []
              : transaction
          }),
          EditorView.lineWrapping,
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return
            if (
              update.transactions.some((transaction) => transaction.annotation(programmaticReplace))
            )
              return
            const text = update.state.sliceDoc()
            autosaveRef.current.change(text)
            if (previewChange.current) {
              if (previewTimer.current) clearTimeout(previewTimer.current)
              previewTimer.current = setTimeout(() => {
                if (mounted.current) previewChange.current?.(text)
              }, 120)
            }
            const cursor = update.state.selection.main.head
            if (update.state.doc.sliceString(Math.max(0, cursor - 2), cursor) === "[[") {
              queueMicrotask(() => {
                if (mounted.current) startCompletion(update.view)
              })
            }
          }),
        ],
      }),
    })
    editor.current = view
    let active = true
    const updateWritable = (): void => {
      if (!active) return
      const writable = recoveryReady.current && !reloadPending.current && !switchReadOnly.current
      setEditorWritable(writable)
      view.dispatch({
        effects: editing.current.reconfigure([
          EditorState.readOnly.of(!writable),
          EditorView.editable.of(writable),
        ]),
      })
    }
    refreshWritable.current = updateWritable
    const loadRecovery = async (): Promise<void> => {
      recoveryReady.current = false
      recoveryWritesEnabled.current = false
      setRecoveryLoadError(undefined)
      setUnknownRecoveryWarning(false)
      updateWritable()
      let result: IpcResult<NoteRecovery | undefined>
      try {
        result = await recovery.get()
      } catch {
        if (active) setRecoveryLoadError(["无法检查本地恢复稿。请重试或明确选择继续。", "Could not check for a local recovery copy. Retry or choose to continue."])
        return
      }
      if (!active) return
      if (!result.ok) {
        setRecoveryLoadError(result.error.message || ["无法检查本地恢复稿。", "Could not check for a local recovery copy."])
        return
      }
      if (result.value?.markdown === document.markdown) {
        setMaintenanceRecovery(result.value)
        try {
          const discarded = await recovery.discard({
            path: document.path,
            contentHash: result.value.contentHash,
          })
          if (!active) return
          if (discarded.ok) {
            setMaintenanceRecovery(undefined)
            setMaintenanceWarning(undefined)
          } else setMaintenanceWarning([`恢复稿清理失败：${discarded.error.message}`, `Could not remove the recovery copy: ${discarded.error.message}`])
        } catch {
          if (!active) return
          setMaintenanceWarning(["恢复稿清理失败，请重试。", "Could not remove the recovery copy. Try again."])
        }
      } else if (result.value !== undefined) setRecoveryPrompt(result.value)
      recoveryWritesEnabled.current = true
      recoveryReady.current = true
      updateWritable()
    }
    retryRecoveryLoad.current = () => void loadRecovery()
    void loadRecovery()
    return () => {
      active = false
      mounted.current = false
      recoveryReady.current = false
      reloadPending.current = false
      editor.current = undefined
      view.destroy()
    }
  }, [document.path])

  useLayoutEffect(() => {
    refreshWritable.current()
  }, [readOnly])

  useEffect(() => {
    setImageLibraryPath(undefined)
    setPreviewSelectionRequired(false)
  }, [document.path, editorWritable])

  const revealPreview = (): void => {
    const view = editor.current
    if (!view || readOnly) return
    const selection = view.state.selection.main
    const text = view.state.sliceDoc(selection.from, selection.to)
    if (!text.trim()) {
      setPreviewSelectionRequired(true)
      return
    }
    setPreviewSelectionRequired(false)
    onRevealPreview?.({
      text,
      positionRatio: (selection.from + selection.to) / 2 / Math.max(1, view.state.doc.length),
    })
  }

  useEffect(() => {
    const view = editor.current
    if (!view) return
    view.dispatch({
      effects: completion.current.reconfigure(
        autocompletion({
          override: [
            wikiCompletion(notes, document.path.split("/")[1] as NoteSummary["domain"], domains),
          ],
          activateOnTyping: true,
        }),
      ),
    })
  }, [document.path, notes, domains])

  const replace = (next: NoteRecovery): void => {
    const view = editor.current
    if (!view || switchReadOnly.current) return
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next.markdown } })
  }

  const replaceFromDisk = async (next: NoteDocument): Promise<boolean> => {
    if (switchReadOnly.current) return false
    const reset = await autosave.reset(next)
    const view = editor.current
    if (!reset || !view || switchReadOnly.current) return false
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: next.markdown },
      annotations: programmaticReplace.of(true),
    })
    return true
  }

  const readExternal = async (): Promise<NoteDocument | undefined> => {
    try {
      const result = await read()
      if (!result.ok || !mounted.current) {
        if (mounted.current) setReadError(result.ok ? ["无法读取最新磁盘内容", "Could not read the latest file contents"] : result.error.message)
        return undefined
      }
      setReadError(undefined)
      setExternal(result.value)
      return result.value
    } catch {
      if (mounted.current) setReadError(["无法读取最新磁盘内容", "Could not read the latest file contents"])
      return undefined
    }
  }

  const reloadExternal = async (): Promise<void> => {
    if (reloadPending.current || switchReadOnly.current) return
    reloadPending.current = true
    refreshWritable.current()
    try {
      const next = await readExternal()
      if (!next || switchReadOnly.current) return
      await replaceFromDisk(next)
    } finally {
      reloadPending.current = false
      refreshWritable.current()
    }
  }

  const continueWithoutRecovery = (): void => {
    recoveryWritesEnabled.current = false
    recoveryReady.current = true
    setRecoveryLoadError(undefined)
    setUnknownRecoveryWarning(true)
    refreshWritable.current()
  }

  const retryMaintenanceCleanup = async (): Promise<void> => {
    if (!maintenanceRecovery) return
    try {
      const result = await recovery.discard({
        path: document.path,
        contentHash: maintenanceRecovery.contentHash,
      })
      if (!mounted.current) return
      if (result.ok) {
        setMaintenanceRecovery(undefined)
        setMaintenanceWarning(undefined)
      } else setMaintenanceWarning([`恢复稿清理失败：${result.error.message}`, `Could not remove the recovery copy: ${result.error.message}`])
    } catch {
      if (mounted.current) setMaintenanceWarning(["恢复稿清理失败，请重试。", "Could not remove the recovery copy. Try again."])
    }
  }

  const statusLabel = {
    saved: t("已保存", "Saved"),
    saving: t("正在保存…", "Saving…"),
    failed: t("保存失败", "Save failed"),
    conflict: t("外部文件已修改", "File changed on disk"),
  }[autosave.state]

  useEffect(() => {
    onSaveStateChange?.(statusLabel)
  }, [onSaveStateChange, statusLabel])

  return (
    <div className="markdown-editor">
      <div className="editor-toolbar" aria-label={t("编辑器工具栏", "Editor toolbar")}>
        <button
          type="button"
          disabled={readOnly}
          onClick={() => editor.current && undo(editor.current)}
          aria-label={t("撤销", "Undo")}
        >
          {t("撤销", "Undo")}
        </button>
        <button
          type="button"
          disabled={readOnly}
          onClick={() => editor.current && redo(editor.current)}
          aria-label={t("重做", "Redo")}
        >
          {t("重做", "Redo")}
        </button>
        <button
          type="button"
          disabled={readOnly}
          onClick={() => editor.current && openSearchPanel(editor.current)}
          aria-label={t("搜索", "Search")}
        >
          {t("搜索", "Search")}
        </button>
        <button type="button" disabled={readOnly} onClick={revealPreview} aria-label={t("定位预览", "Locate in preview")}>
          {t("定位预览", "Locate in preview")}
        </button>
        {!hideImages ? <button
          type="button"
          disabled={!editorWritable}
          onClick={() => setImageLibraryPath(document.path)}
          aria-label={t("图片库", "Image library")}
        >
          {t("图片库", "Image library")}
        </button> : null}
        {(previewSelectionMessage ?? previewNavigationMessage) ? (
          <span
            className="preview-navigation-status"
            role="status"
            aria-live="polite"
            aria-label={t("预览定位状态", "Preview navigation status")}
          >
            {previewSelectionMessage ?? previewNavigationMessage}
          </span>
        ) : null}
      </div>
      {readOnly ? (
        <p role="status" aria-label={t("编辑器切换状态", "Editor switching status")} className="save-state">
          {t("正在准备切换博客，编辑已暂停。", "Editing is paused while switching blogs.")}
        </p>
      ) : null}
      <div ref={host} className="codemirror-host" />
      <div
        className={`save-state save-${autosave.state}`}
        role={autosave.state === "failed" || autosave.state === "conflict" ? "alert" : "status"}
        aria-live="polite"
        aria-label={t("保存状态", "Save status")}
      >
        <span>{statusLabel}</span>
        {autosave.error ? <small>{autosave.error.message}</small> : null}
        {autosave.state === "conflict" ? (
          <span className="conflict-actions">
            <button type="button" disabled={readOnly} onClick={() => void reloadExternal()}>
              {t("重新加载", "Reload")}
            </button>
            <button
              type="button"
              onClick={() => void readExternal().then((next) => next && setComparisonOpen(true))}
            >
              {t("比较", "Compare")}
            </button>
          </span>
        ) : null}
      </div>
      {readError ? (
        <p className="editor-read-error" role="alert">
          {displayMessage(readError)}
        </p>
      ) : null}

      {recoveryLoadError ? (
        <div className="editor-recovery-warning" role="alert">
          <span>{displayMessage(recoveryLoadError)}</span>
          <button type="button" onClick={() => retryRecoveryLoad.current()}>
            {t("重试检查", "Retry check")}
          </button>
          <button type="button" onClick={continueWithoutRecovery}>
            {t("不加载恢复稿继续", "Continue without loading recovery copy")}
          </button>
        </div>
      ) : null}
      {unknownRecoveryWarning ? (
        <div className="editor-recovery-warning" role="status">
          <span>{t("恢复稿状态未知；继续编辑不会覆盖状态未知的恢复稿。", "Recovery status is unknown. Continuing preserves existing recovery copies.")}</span>
          <button type="button" onClick={() => retryRecoveryLoad.current()}>
            {t("重新检查", "Check again")}
          </button>
        </div>
      ) : null}
      {maintenanceWarning ? (
        <div className="editor-recovery-warning" role="status">
          <span>{displayMessage(maintenanceWarning)}</span>
          <button type="button" onClick={() => void retryMaintenanceCleanup()}>
            {t("重试清理", "Retry cleanup")}
          </button>
        </div>
      ) : null}

      {editorWritable && imageLibraryPath === document.path ? (
        <ImageLibrary
          path={document.path}
          title={notes.find((note) => note.path === document.path)?.title ?? document.path}
          api={images}
          onClose={() => setImageLibraryPath(undefined)}
        />
      ) : null}

      {recoveryPrompt ? (
        <ModalShell
          labelId={confirmStaleRecovery ? "stale-recovery-confirm-title" : "recovery-title"}
          className="editor-dialog"
          onClose={() => setConfirmStaleRecovery(false)}
          closeDisabled={!confirmStaleRecovery}
        >
          {confirmStaleRecovery ? (
            <>
              <h2 id="stale-recovery-confirm-title">{t("确认使用旧恢复稿", "Confirm use of the older recovery copy")}</h2>
              <p>{t("这会用旧恢复稿替换编辑器内容，并以当前磁盘版本作为下一次保存基线。", "This replaces the editor contents with the older recovery copy and uses the current file as the baseline for the next save.")}</p>
              <div className="dialog-actions">
                <button type="button" onClick={() => setConfirmStaleRecovery(false)}>
                  {t("取消", "Cancel")}
                </button>
                <button
                  type="button"
                  disabled={readOnly}
                  onClick={() => {
                    replace(recoveryPrompt)
                    setConfirmStaleRecovery(false)
                    setRecoveryPrompt(undefined)
                  }}
                >
                  {t("确认覆盖当前版本", "Overwrite current version")}
                </button>
              </div>
            </>
          ) : (
            <>
              <h2 id="recovery-title">
                {recoveryPrompt.baseMtimeMs === document.mtimeMs &&
                recoveryPrompt.baseContentHash === document.contentHash
                  ? t("恢复未保存内容", "Recover unsaved changes")
                  : t("旧恢复稿与磁盘版本冲突", "Recovery copy conflicts with the file on disk")}
              </h2>
              <p>
                {recoveryPrompt.baseMtimeMs === document.mtimeMs &&
                recoveryPrompt.baseContentHash === document.contentHash
                  ? t("检测到这篇笔记的本地恢复副本。确认前不会替换当前编辑内容。", "A local recovery copy was found for this note and can replace the editor contents when you confirm.")
                  : t("磁盘版本已在恢复稿之后改变。旧稿不会自动保存；请先比较并明确确认。", "The file on disk changed after this recovery copy was created. Compare both versions and confirm before using the older copy.")}
              </p>
              <p className="recovery-delete-warning">
                {t("丢弃操作会永久删除本机恢复稿，无法从回收站找回。", "Discarding permanently deletes the local recovery copy.")}
              </p>
              {recoveryActionError ? <p role="alert">{displayMessage(recoveryActionError)}</p> : null}
              {recoveryComparisonOpen ? (
                <Comparison
                  left={document.markdown}
                  right={recoveryPrompt.markdown}
                  leftLabel={t("磁盘当前内容", "Current file contents")}
                  rightLabel={t("旧恢复稿内容", "Older recovery copy")}
                />
              ) : null}
              <div className="dialog-actions">
                {recoveryPrompt.baseMtimeMs === document.mtimeMs &&
                recoveryPrompt.baseContentHash === document.contentHash ? (
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => {
                      replace(recoveryPrompt)
                      setRecoveryPrompt(undefined)
                    }}
                  >
                    {t("恢复", "Recover")}
                  </button>
                ) : (
                  <>
                    <button type="button" onClick={() => setRecoveryComparisonOpen(true)}>
                      {t("比较版本", "Compare versions")}
                    </button>
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() => setConfirmStaleRecovery(true)}
                    >
                      {t("仍使用恢复稿", "Use recovery copy")}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  disabled={readOnly}
                  onClick={() =>
                    void recovery
                      .discard({ path: document.path, contentHash: recoveryPrompt.contentHash })
                      .then((result) => {
                        if (!mounted.current) return
                        if (result.ok) {
                          setRecoveryPrompt(undefined)
                          setRecoveryActionError(undefined)
                        } else setRecoveryActionError(result.error.message)
                      })
                      .catch(() => {
                        if (mounted.current) setRecoveryActionError(["无法永久删除恢复稿。", "Could not permanently delete the recovery copy."])
                      })
                  }
                >
                  {t("永久删除恢复稿", "Permanently delete recovery copy")}
                </button>
              </div>
            </>
          )}
        </ModalShell>
      ) : null}

      {comparisonOpen && external ? (
        <ModalShell
          labelId="external-compare-title"
          className="editor-dialog compare-dialog"
          onClose={() => setComparisonOpen(false)}
        >
          <h2 id="external-compare-title">{t("比较外部修改", "Compare changes on disk")}</h2>
          <Comparison
            left={editor.current?.state.sliceDoc() ?? ""}
            right={external.markdown}
            leftLabel={t("编辑器内容", "Editor contents")}
            rightLabel={t("磁盘内容", "File contents")}
          />
          <button type="button" onClick={() => setComparisonOpen(false)}>
            {t("关闭", "Close")}
          </button>
        </ModalShell>
      ) : null}
    </div>
  )
})
