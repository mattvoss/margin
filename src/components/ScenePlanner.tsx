import {
  type ClipboardEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useReducer,
} from 'react'
import {
  ArrowUp,
  ChartNoAxesColumnIncreasing,
  Check,
  ChevronDown,
  Compass,
  Copy,
  CornerDownLeft,
  FilePenLine,
  Loader2,
  Plus,
  Square,
  Wrench,
  X,
} from 'lucide-react'
import { useEditorStore } from '../stores/editorStore'
import { useCharactersStore } from '../stores/charactersStore'
import { useSettingsStore, type AppSettings } from '../stores/settingsStore'
import { toast } from '../stores/toastStore'
import { API_BASE, apiFetch } from '../lib/api'
import { streamSSE } from '../lib/stream-sse'
import { initialAssistRunState, reduceAssistStream } from '../lib/assist-stream'
import {
  buildMentionAliases,
  findMentionRanges,
  mentionTextFor,
  type ReferenceFile,
} from '../lib/fileMentions'
import { parseMentionQuery } from '../lib/mentionQuery'
import {
  plannerMentionOptions,
  type PlannerMentionOption,
} from '../lib/scenePlannerMentions'
import { AssistMarkdown } from './AssistMarkdown'
import { AgentQuestionnaire, type AgentQuestion } from './AgentQuestionnaire'
import { Button } from '@/components/ui/button'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { Chat, ChatMessages } from '@/components/ui/chat'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
} from '@/components/ui/input-group'
import { Message, MessageContent, MessageFooter } from '@/components/ui/message'
import { MessageScroller, MessageScrollerViewport } from '@/components/ui/message-scroller'
import { Trace, TraceIcon, TraceLine, TraceTitle } from '@/components/ui/trace'
import { Context, ContextLabel, ContextValue } from '@/components/ui/context'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { Progress } from '@/components/ui/progress'
import { CurrentStateButton } from './CurrentStateButton'

interface PlannerHarness {
  id: string
  name: string
  installed: boolean
  version: string | null
}

interface ScenePlannerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  harnessList: PlannerHarness[]
}

interface PlannerMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  thinking?: string
  model?: string
  agent?: 'planner' | 'drafter'
  planReady?: boolean
  /** True when the model only produced reasoning and no final answer. */
  incomplete?: boolean
}

interface PlannerSubagentState {
  id: string
  label: string
  status: 'running' | 'completed' | 'failed'
  task?: string
  output: string
  thinking: string
  model?: string
}

const INCOMPLETE_NOTICE =
  'The model returned reasoning but no final plan. Expand **Thought process** below to read what it produced, then try again.'

function isCompleteScenePlan(text: string): boolean {
  return /(?:SCENE GOAL|BEATS)\s*:/i.test(text)
}

function sceneWorkflow(text: string): 'light_edit' | 'substantial_rewrite' | 'restart' | null {
  const match = text.match(/WORKFLOW\s*:\s*(LIGHT_EDIT|SUBSTANTIAL_REWRITE|RESTART_WITH_NEW_OPTIONS)/i)
  if (!match) return null
  if (match[1].toUpperCase() === 'LIGHT_EDIT') return 'light_edit'
  if (match[1].toUpperCase() === 'SUBSTANTIAL_REWRITE') return 'substantial_rewrite'
  return 'restart'
}

type ModelChoice =
  | { kind: 'endpoint'; id: string }
  | { kind: 'harness'; id: string }

const SUGGESTIONS = [
  'What should happen next?',
  'Outline three beats for the next scene.',
  'What conflict would raise the stakes?',
  'What is the strongest opening beat?',
]

const STORAGE_PREFIX = 'margin:scene-planner'

function storageKey(kind: 'session' | 'model', workspace: string): string {
  return `${STORAGE_PREFIX}:${kind}:${workspace}`
}

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // Storage can be unavailable in private windows; the session still works.
  }
}

function choiceKey(choice: ModelChoice): string {
  return `${choice.kind}:${choice.id}`
}

function parseChoice(value: string): ModelChoice | null {
  const idx = value.indexOf(':')
  if (idx <= 0) return null
  const kind = value.slice(0, idx)
  const id = value.slice(idx + 1)
  if (!id) return null
  if (kind === 'endpoint') return { kind: 'endpoint', id }
  if (kind === 'harness') return { kind: 'harness', id }
  return null
}

function availableChoice(
  choice: ModelChoice | null,
  settings: AppSettings,
  harnessList: PlannerHarness[],
): choice is ModelChoice {
  if (!choice) return false
  if (choice.kind === 'endpoint') return !!settings.endpoints?.[choice.id]
  return harnessList.some((h) => h.id === choice.id && h.installed)
}

function defaultChoice(settings: AppSettings, harnessList: PlannerHarness[]): ModelChoice | null {
  const configuredHarness = settings.default_harness
  if (
    configuredHarness &&
    configuredHarness !== 'none' &&
    harnessList.some((h) => h.id === configuredHarness && h.installed)
  ) {
    return { kind: 'harness', id: configuredHarness }
  }
  if (settings.active_endpoint && settings.endpoints?.[settings.active_endpoint]) {
    return { kind: 'endpoint', id: settings.active_endpoint }
  }
  const endpoint = Object.keys(settings.endpoints ?? {})[0]
  if (endpoint) return { kind: 'endpoint', id: endpoint }
  const harness = harnessList.find((h) => h.installed)
  return harness ? { kind: 'harness', id: harness.id } : null
}

function choiceLabel(
  choice: ModelChoice | null,
  settings: AppSettings,
  harnessList: PlannerHarness[],
): string {
  if (!choice) return 'Choose a model'
  if (choice.kind === 'endpoint') {
    const endpoint = settings.endpoints?.[choice.id]
    return endpoint?.model || choice.id.replace(/_/g, ' ')
  }
  const harness = harnessList.find((h) => h.id === choice.id)
  return harness?.name ?? choice.id
}

function cursorParagraph(): string {
  const state = useEditorStore.getState()
  const editor = state.editor
  if (!editor || editor.isDestroyed) return ''
  let paragraph = ''
  editor.state.doc.forEach((node, offset) => {
    if (node.type.name === 'paragraph' || node.type.name === 'heading') {
      const from = offset
      const to = offset + node.nodeSize
      if (state.anchorPosition >= from && state.anchorPosition < to) {
        paragraph = node.textContent
      }
    }
  })
  return paragraph
}

function plannerInputData(element: HTMLElement | null): { text: string; refs: ReferenceFile[]; subagent: string | null } {
  if (!element) return { text: '', refs: [], subagent: null }
  const refs: ReferenceFile[] = []
  let subagent: string | null = null
  const clone = element.cloneNode(true) as HTMLElement
  clone.querySelectorAll<HTMLElement>('[data-planner-mention]').forEach((chip) => {
    const path = chip.dataset.path ?? ''
    const name = chip.dataset.name ?? ''
    if (path && name) refs.push({ path, name })
    if (!subagent && chip.dataset.subagent) subagent = chip.dataset.subagent
    chip.replaceWith(document.createTextNode(chip.dataset.mention ?? `@${name}`))
  })
  return { text: (clone.innerText ?? clone.textContent ?? '').trim(), refs, subagent }
}

function plannerTextBeforeCaret(element: HTMLElement): string {
  const selection = window.getSelection()
  if (!selection?.rangeCount) return ''
  const caret = selection.getRangeAt(0)
  if (!element.contains(caret.startContainer)) return ''
  const range = document.createRange()
  range.selectNodeContents(element)
  range.setEnd(caret.startContainer, caret.startOffset)
  const clone = document.createElement('div')
  clone.appendChild(range.cloneContents())
  clone.querySelectorAll<HTMLElement>('[data-planner-mention]').forEach((chip) => {
    chip.replaceWith(document.createTextNode(chip.dataset.mention ?? ''))
  })
  return clone.innerText ?? clone.textContent ?? ''
}

function createPlannerMentionChip(option: Extract<PlannerMentionOption, { kind: 'file' | 'subagent' }>, mention: string): HTMLSpanElement {
  const chip = document.createElement('span')
  chip.contentEditable = 'false'
  chip.dataset.plannerMention = 'true'
  if (option.kind === 'file') {
    chip.dataset.path = option.path
    chip.dataset.name = option.name
  } else {
    chip.dataset.subagent = option.id
    chip.dataset.name = option.label
  }
  chip.dataset.mention = mention
  chip.className =
    'mx-0.5 inline-flex max-w-[240px] items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-hover)] px-2 py-0.5 align-middle leading-none text-[10px] font-medium text-[var(--text-heading)]'

  const icon = document.createElement('span')
  icon.className = 'shrink-0 text-[var(--accent-brown)]'
  icon.textContent = '@'
  const label = document.createElement('span')
  label.className = 'truncate'
  label.textContent = mention.slice(1).replace(/\.md$/i, '')
  const remove = document.createElement('button')
  remove.type = 'button'
  remove.dataset.plannerMentionRemove = 'true'
  remove.setAttribute('aria-label', `Remove ${mention} reference`)
  remove.className = 'ml-0.5 shrink-0 text-[var(--text-muted)] hover:text-[var(--text-heading)]'
  remove.textContent = '×'
  chip.append(icon, label, remove)
  return chip
}

function renderPlannerMentions(text: string, files: ReferenceFile[]): ReactNode {
  const mentions = findMentionRanges(text, buildMentionAliases(files))
  if (mentions.length === 0) return text

  const content: ReactNode[] = []
  let cursor = 0
  for (const [index, mention] of mentions.entries()) {
    if (mention.from < cursor) continue
    if (mention.from > cursor) content.push(text.slice(cursor, mention.from))
    const label = text.slice(mention.from, mention.to)
    content.push(
      <span
        key={`${mention.from}-${mention.target.path}-${index}`}
        title={mention.target.path}
        className="mx-0.5 inline-flex max-w-[240px] items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-hover)] px-2 py-0.5 align-middle leading-none text-[10px] font-medium text-[var(--text-heading)]"
      >
        <span className="shrink-0 text-[var(--accent-brown)]">@</span>
        <span className="truncate">{label.slice(1).replace(/\.md$/i, '')}</span>
      </span>,
    )
    cursor = mention.to
  }
  if (cursor < text.length) content.push(text.slice(cursor))
  return content
}

export function ScenePlanner({ open, onOpenChange, harnessList }: ScenePlannerProps) {
  const settings = useSettingsStore((s) => s.settings)
  const setShowSettings = useSettingsStore((s) => s.setShowSettings)
  const setSettingsTab = useSettingsStore((s) => s.setSettingsTab)
  const setCharactersDialogOpen = useCharactersStore((s) => s.setDialogOpen)
  const currentFilePath = useEditorStore((s) => s.currentFilePath)
  const openedFiles = useEditorStore((s) => s.openedFiles)
  const workspace = settings.linked_workspace_dir ?? 'sample'

  const [sessionId, setSessionId] = useState<string>(() => {
    const stored = readStored(storageKey('session', workspace))
    return stored || crypto.randomUUID()
  })
  const [choice, setChoice] = useState<ModelChoice | null>(() => {
    const stored = readStored(storageKey('model', workspace))
    return (stored ? parseChoice(stored) : null) ?? null
  })
  const [messages, setMessages] = useState<PlannerMessage[]>([])
  const [replyAgent, setReplyAgent] = useState<'planner' | 'drafter'>('planner')
  const [input, setInput] = useState('')
  const [availableFiles, setAvailableFiles] = useState<ReferenceFile[]>([])
  const [mentionOpen, setMentionOpen] = useState(false)
  const [mentionQuery, setMentionQuery] = useState('')
  const [highlightedMention, setHighlightedMention] = useState(0)
  const [isStreaming, setIsStreaming] = useState(false)
  const [isRestoring, setIsRestoring] = useState(false)
  const [streamingText, setStreamingText] = useState('')
  const [streamingThinking, setStreamingThinking] = useState('')
  const [streamingModel, setStreamingModel] = useState<string | null>(null)
  const [toolRows, setToolRows] = useState<Array<{ tool: string; detail: string }>>([])
  const [subagentRows, setSubagentRows] = useState<PlannerSubagentState[]>([])
  const [error, setError] = useState('')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [lastPromptTokens, setLastPromptTokens] = useState(0)
  const [lastCompletionTokens, setLastCompletionTokens] = useState(0)
  const [clarification, setClarification] = useState<{ id: string; questions: AgentQuestion[]; message: string } | null>(null)
  const [clarificationAnswers, setClarificationAnswers] = useState<Record<string, string>>({})
  const [, dispatchAssistRun] = useReducer(reduceAssistStream, initialAssistRunState)

  const abortRef = useRef<AbortController | null>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLDivElement>(null)
  const runIdRef = useRef(0)
  const restoreSessionRef = useRef<string | null>(null)

  const endpoints = useMemo(() => Object.entries(settings.endpoints ?? {}), [settings.endpoints])
  const installedHarnesses = useMemo(
    () => harnessList.filter((h) => h.installed),
    [harnessList],
  )
  const mentionFiles = useMemo(() => {
    const files = new Map<string, ReferenceFile>()
    for (const file of [...availableFiles, ...openedFiles]) {
      if (!file || typeof file.path !== 'string' || typeof file.name !== 'string') continue
      files.set(file.path, { name: file.name, path: file.path })
    }
    return [...files.values()]
  }, [availableFiles, openedFiles])
  const mentionOptions = useMemo(
    () => plannerMentionOptions(mentionFiles, mentionQuery, null),
    [mentionFiles, mentionQuery],
  )

  useEffect(() => {
    if (!mentionOpen || mentionOptions.length === 0) return
    const option = document.querySelector<HTMLElement>(`[data-scene-mention-index="${highlightedMention}"]`)
    option?.scrollIntoView({ block: 'nearest' })
  }, [highlightedMention, mentionOpen, mentionOptions.length])

  const resolvedChoice = useMemo(
    () =>
      availableChoice(choice, settings, harnessList)
        ? choice
        : defaultChoice(settings, harnessList),
    [choice, settings, harnessList],
  )
  const choiceModelLabel = choiceLabel(resolvedChoice, settings, harnessList)
  const draftEndpointId =
    resolvedChoice?.kind === 'endpoint'
      ? resolvedChoice.id
      : settings.active_endpoint && settings.endpoints?.[settings.active_endpoint]
        ? settings.active_endpoint
        : endpoints[0]?.[0] ?? null
  const modelLabel =
    replyAgent === 'drafter' && draftEndpointId
      ? settings.endpoints?.[draftEndpointId]?.model || draftEndpointId
      : choiceModelLabel
  const contextWindow = useMemo(() => {
    let value: number | undefined
    if (replyAgent === 'drafter') {
      value = draftEndpointId
        ? settings.endpoints?.[draftEndpointId]?.context_window ??
          settings.default_context_window ??
          8192
        : undefined
    } else if (resolvedChoice?.kind === 'harness') {
      value = settings.harnesses?.[resolvedChoice.id]?.context_window
    } else if (resolvedChoice?.kind === 'endpoint') {
      value =
        settings.endpoints?.[resolvedChoice.id]?.context_window ??
        settings.default_context_window ??
        8192
    }
    const parsed = Number(value)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
  }, [resolvedChoice, settings, replyAgent, draftEndpointId])
  const contextPercent = contextWindow
    ? Math.min(100, (lastPromptTokens / contextWindow) * 100)
    : 0

  useEffect(() => {
    writeStored(storageKey('session', workspace), sessionId)
  }, [sessionId, workspace])

  useEffect(() => {
    if (resolvedChoice) writeStored(storageKey('model', workspace), choiceKey(resolvedChoice))
  }, [resolvedChoice, workspace])

  useEffect(() => {
    return () => abortRef.current?.abort()
  }, [])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    apiFetch(`${API_BASE}/api/workspace/files`)
      .then((res) => (res.ok ? res.json() : []))
      .then((data: unknown) => {
        if (!cancelled && Array.isArray(data)) {
          setAvailableFiles(
            data.filter(
              (file): file is ReferenceFile =>
                typeof file?.name === 'string' && typeof file?.path === 'string',
            ),
          )
        }
      })
      .catch((err) => console.error('Failed to load planner mention files:', err))
    return () => {
      cancelled = true
    }
  }, [open, workspace])

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' })
  }, [messages.length, streamingText, streamingThinking, toolRows.length, isRestoring])

  // Restore the persisted planner session the first time the dialog opens.
  useEffect(() => {
    if (!open || restoreSessionRef.current === sessionId) return
    restoreSessionRef.current = sessionId
    let cancelled = false
    setIsRestoring(true)
    apiFetch(
      `${API_BASE}/api/assist/simple/logs?session_id=${encodeURIComponent(sessionId)}`,
    )
      .then((res) => (res.ok ? res.json() : []))
      .then((data: unknown) => {
        if (cancelled || !Array.isArray(data)) return
        const restored: PlannerMessage[] = []
        const plannerLogs = data.filter((raw) => {
          const mode = (raw as Record<string, unknown>).mode
          return mode === 'planner' || mode === 'planner_draft'
        })
        for (const raw of plannerLogs) {
          const log = raw as Record<string, unknown>
          const agent = log.mode === 'planner_draft' ? 'drafter' : 'planner'
          const instruction = typeof log.instruction === 'string' ? log.instruction.trim() : ''
          const output = typeof log.output === 'string' ? log.output.trim() : ''
          const thinking =
            typeof log.thinking_output === 'string' ? log.thinking_output.trim() : ''
          const id = String(log.id ?? crypto.randomUUID())
          if (instruction) {
            restored.push({ id: `${id}-user`, role: 'user', content: instruction })
          }
          if (output || thinking) {
            restored.push({
              id: `${id}-assistant`,
              role: 'assistant',
              content: output || INCOMPLETE_NOTICE,
              thinking: thinking || undefined,
              model: typeof log.model_used === 'string' ? log.model_used : undefined,
              agent,
              planReady: agent === 'planner' && !!output && isCompleteScenePlan(output),
              incomplete: !output,
            })
          }
        }
        const latest = plannerLogs.at(-1) as Record<string, unknown> | undefined
        setLastPromptTokens(
          typeof latest?.context_prompt_tokens === 'number'
            ? latest.context_prompt_tokens
            : typeof latest?.prompt_tokens === 'number'
              ? latest.prompt_tokens
              : 0,
        )
        setLastCompletionTokens(
          typeof latest?.completion_tokens === 'number' ? latest.completion_tokens : 0,
        )
        const latestAssistant = [...restored].reverse().find((message) => message.role === 'assistant')
        setReplyAgent(latestAssistant?.agent === 'drafter' ? 'planner' : latestAssistant?.agent ?? 'planner')
        setMessages((prev) => (prev.length > 0 ? prev : restored))
      })
      .catch((err) => {
        console.error('Failed to restore planner session:', err)
      })
      .finally(() => {
        if (!cancelled) setIsRestoring(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, sessionId])

  const handleStop = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    if (sessionId) {
      void apiFetch(`${API_BASE}/api/assist/simple/stop/${sessionId}`, { method: 'POST' }).catch(
        (err) => console.error('Failed to stop planner:', err),
      )
    }
  }, [sessionId])

  const handleNewPlan = () => {
    handleStop()
    runIdRef.current += 1
    const next = crypto.randomUUID()
    restoreSessionRef.current = null
    setSessionId(next)
    setMessages([])
    setReplyAgent('planner')
    setInput('')
    setLastPromptTokens(0)
    setLastCompletionTokens(0)
    inputRef.current?.replaceChildren()
    setMentionOpen(false)
    setError('')
    setIsStreaming(false)
    setStreamingText('')
    setStreamingThinking('')
    setStreamingModel(null)
    setToolRows([])
    setSubagentRows([])
  }

  const openEndpointSettings = () => {
    setSettingsTab('endpoints')
    setShowSettings(true)
    onOpenChange(false)
  }

  const openHarnessSettings = () => {
    setSettingsTab('harnesses')
    setShowSettings(true)
    onOpenChange(false)
  }

  const handleSend = async (
    approvedPlan?: PlannerMessage,
    retryMessage?: string,
    retryClarification?: { id: string },
    retryAnswers?: Record<string, string>,
  ) => {
    const isDraftHandoff = !!approvedPlan
    // Follow-up guidance after a completed draft returns to the planner for
    // workflow triage. Only the explicit approval button starts drafting.
    const isDrafting = isDraftHandoff
    const composer = plannerInputData(inputRef.current)
    const text = retryMessage ?? (isDraftHandoff ? 'Draft this scene from the approved plan.' : composer.text)
    if (!text || isStreaming) return
    if (!isDrafting && !resolvedChoice) {
      toast.error('Add an endpoint in Settings → Endpoints, or install an agent harness.')
      return
    }
    if (isDrafting && !draftEndpointId) {
      toast.error('Choose an endpoint to draft the scene. Agent harnesses are used for planning only.')
      return
    }

    const runId = ++runIdRef.current
    const userMessage: PlannerMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: text,
    }
    setMessages((prev) => [...prev, userMessage])
    if (!isDraftHandoff) {
      setInput('')
      inputRef.current?.replaceChildren()
      setMentionOpen(false)
    }
    setError('')
    setStreamingText('')
    setStreamingThinking('')
    setStreamingModel(null)
    setToolRows([])
    setIsStreaming(true)

    const abort = new AbortController()
    abortRef.current = abort
    let full = ''
    let thinking = ''
    let model: string | null = null
    let committed = false

    const agentRole: PlannerMessage['agent'] = isDrafting ? 'drafter' : 'planner'
    const fallbackModel = isDrafting
      ? settings.endpoints?.[draftEndpointId!]?.model || draftEndpointId!
      : modelLabel
    dispatchAssistRun({ type: 'run_started', mode: isDrafting ? 'planner_draft' : 'planner', runId, model: fallbackModel, endpointId: isDrafting ? draftEndpointId : resolvedChoice?.kind === 'endpoint' ? resolvedChoice.id : undefined })
    dispatchAssistRun({ type: 'stage_started', stage: isDrafting ? 'drafter' : 'planner', label: isDrafting ? 'Draft' : 'Plan' })
    const commit = (content: string, thought: string, usedModel: string | null) => {
      const trimmedContent = content.trim()
      const trimmedThinking = thought.trim()
      if (committed || (!trimmedContent && !trimmedThinking)) return
      committed = true
      setMessages((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          content: trimmedContent || INCOMPLETE_NOTICE,
          thinking: trimmedThinking || undefined,
          model: usedModel || undefined,
          agent: agentRole,
          planReady: !isDrafting && !!trimmedContent && isCompleteScenePlan(trimmedContent),
          incomplete: !trimmedContent,
        },
      ])
       // A completed draft is followed by planner triage, not another draft.
       setReplyAgent(isDrafting ? 'planner' : agentRole)
    }

    try {
      const state = useEditorStore.getState()
      const activeFilename = state.currentFilePath
        ? state.currentFilePath.split('/').pop()
        : undefined
      const body: Record<string, unknown> = {
        content: state.content,
        message: text,
        mode: isDrafting ? 'planner_draft' : 'planner',
        session_id: sessionId,
        harness:
          !isDrafting && resolvedChoice?.kind === 'harness' ? resolvedChoice.id : 'none',
        endpoint_id: isDrafting
          ? draftEndpointId
          : resolvedChoice?.kind === 'endpoint'
            ? resolvedChoice.id
            : null,
        draft_plan: approvedPlan?.content ?? null,
        ref_files: isDraftHandoff ? [] : composer.refs,
        subagent: isDraftHandoff ? null : composer.subagent,
        available_files: mentionFiles,
        active_filename: activeFilename,
        active_file_path: state.currentFilePath,
        cursor_paragraph_text: cursorParagraph() || null,
        skip_planner: true,
        ...((retryClarification ?? clarification)
          ? {
              clarification_id: (retryClarification ?? clarification)!.id,
              clarification_answers: retryAnswers ?? clarificationAnswers,
            }
          : {}),
      }

      await streamSSE(
        `${API_BASE}/api/assist/simple`,
        body,
        (status, data) => {
          if (runIdRef.current !== runId) return
           if (status === 'chunk') {
            const chunk = typeof data.chunk === 'string' ? data.chunk : ''
            if (chunk) {
              full += chunk
               setStreamingText(full)
               const stage = typeof data.stage === 'string' ? data.stage : ''
               if (stage && stage !== 'planner' && stage !== 'response') {
                 setSubagentRows((rows) => rows.map((row) => row.id === stage ? { ...row, output: row.output + chunk } : row))
               }
             }
          } else if (status === 'thinking_chunk') {
            const chunk = typeof data.chunk === 'string' ? data.chunk : ''
            if (chunk) {
              thinking += chunk
               setStreamingThinking(thinking)
               const stage = typeof data.stage === 'string' ? data.stage : ''
               if (stage && stage !== 'planner' && stage !== 'response') {
                 setSubagentRows((rows) => rows.map((row) => row.id === stage ? { ...row, thinking: row.thinking + chunk } : row))
               }
             }
          } else if (status === 'subagent_started' || status === 'scene_context_started') {
            const id = String(data.subagent ?? data.stage ?? 'agent')
            setSubagentRows((rows) => {
              const existing = rows.find((row) => row.id === id)
              const next = {
                id,
                label: String(data.name ?? id),
                status: 'running' as const,
                task: typeof data.task === 'string' ? data.task : typeof data.purpose === 'string' ? data.purpose : existing?.task,
                output: existing?.output ?? '',
                thinking: existing?.thinking ?? '',
                model: typeof data.model_used === 'string' ? data.model_used : existing?.model,
              }
              return existing ? rows.map((row) => row.id === id ? next : row) : [...rows, next]
            })
          } else if (status === 'subagent_completed' || status === 'scene_context_completed') {
            const id = String(data.subagent ?? data.stage ?? 'agent')
            setSubagentRows((rows) => rows.map((row) => row.id === id ? {
              ...row,
              status: 'completed',
              output: typeof data.result === 'string' ? data.result : typeof data.output === 'string' ? data.output : row.output,
              thinking: typeof data.thinking === 'string' ? data.thinking : row.thinking,
            } : row))
          } else if (status === 'subagent_failed') {
            const id = String(data.subagent ?? 'agent')
            setSubagentRows((rows) => rows.map((row) => row.id === id ? { ...row, status: 'failed', task: String(data.message ?? row.task ?? '') } : row))
          } else if (status === 'tool') {
            dispatchAssistRun({ type: 'tool', stage: isDrafting ? 'drafter' : 'planner', name: String(data.tool || 'tool'), detail: typeof data.detail === 'string' ? data.detail : undefined })
            setToolRows((prev) => [
              ...prev,
              { tool: String(data.tool || 'tool'), detail: String(data.detail || '') },
            ])
          } else if (status === 'questionnaire') {
            const questions = Array.isArray(data.questions) ? data.questions.flatMap((item) => {
              if (!item || typeof item !== 'object') return []
              const value = item as Record<string, unknown>
              return typeof value.id === 'string' && typeof value.question === 'string' && Array.isArray(value.options)
                ? [{ id: value.id, question: value.question, context: typeof value.context === 'string' ? value.context : undefined, options: value.options.filter((option): option is string => typeof option === 'string') }]
                : []
            }) : []
            if (typeof data.clarification_id === 'string' && questions.length) {
              setClarification({ id: data.clarification_id, questions, message: text })
              setClarificationAnswers({})
              setIsStreaming(false)
            }
          } else if (status === 'planner') {
            dispatchAssistRun({ type: 'stage_completed', stage: isDrafting ? 'drafter' : 'planner', output: typeof data.output === 'string' ? data.output : undefined, reasoning: typeof data.thinking_output === 'string' ? data.thinking_output : undefined })
            if (typeof data.output === 'string' && data.output.trim()) {
              full = data.output
              setStreamingText(full)
            }
            if (typeof data.thinking_output === 'string' && data.thinking_output.trim()) {
              thinking = data.thinking_output
              setStreamingThinking(thinking)
            }
            if (typeof data.model_used === 'string') {
              model = data.model_used
              setStreamingModel(model)
            }
            if (typeof data.prompt_tokens === 'number') {
              setLastPromptTokens(data.prompt_tokens)
            }
            if (typeof data.completion_tokens === 'number') {
              setLastCompletionTokens(data.completion_tokens)
            }
          } else if (status === 'error') {
            dispatchAssistRun({ type: 'failed', stage: isDrafting ? 'drafter' : 'planner', message: String(data.detail || 'The planner could not finish.') })
            setError(String(data.detail || 'The planner could not finish.'))
          }
        },
        abort.signal,
        (event) => dispatchAssistRun(event),
      )

      if (runIdRef.current === runId) {
        commit(full, thinking, model ?? fallbackModel)
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        console.error('Planner request failed:', err)
        if (runIdRef.current === runId) {
          setError((err as Error).message || 'The planner could not finish.')
          commit(full, thinking, model)
        }
      } else if (runIdRef.current === runId) {
        // Keep partial output visible after Stop.
        commit(full, thinking, model)
      }
    } finally {
      if (runIdRef.current === runId) {
        setIsStreaming(false)
        setStreamingText('')
        setStreamingThinking('')
        setStreamingModel(null)
        setToolRows([])
        setSubagentRows([])
      }
      if (abortRef.current === abort) abortRef.current = null
    }
  }

  const handleCopy = async (message: PlannerMessage) => {
    try {
      await navigator.clipboard.writeText(message.content)
      setCopiedId(message.id)
      window.setTimeout(() => setCopiedId(null), 2000)
    } catch (err) {
      console.error('Failed to copy planner message:', err)
      toast.error('Could not copy to clipboard.')
    }
  }

  const handleInsert = (message: PlannerMessage) => {
    const editor = useEditorStore.getState().editor
    if (!editor || editor.isDestroyed) return
    editor.chain().focus().insertContent(message.content).run()
  }

  const handleMentionSelect = (option: PlannerMentionOption) => {
    if (option.kind === 'action') {
      setMentionOpen(false)
      if (option.id === 'characters') {
        setCharactersDialogOpen(true)
        return
      }
      if (option.id === 'draft-scene') setReplyAgent('drafter')
      if (option.prompt) setComposerText(option.prompt)
      return
    }
    if (option.kind === 'subagent') {
      const editor = inputRef.current
      const selection = window.getSelection()
      if (!editor || !selection?.rangeCount) return
      const range = selection.getRangeAt(0)
      if (range.startContainer.nodeType !== Node.TEXT_NODE) return
      const textNode = range.startContainer as Text
      const before = plannerTextBeforeCaret(editor)
      const parsed = parseMentionQuery(before)
      if (!parsed) return
      const start = range.startOffset - parsed.query.length - 1
      if (start < 0) return
      range.setStart(textNode, start)
      range.deleteContents()
      const mention = `@${option.id}`
      const chip = createPlannerMentionChip(option, mention)
      const spacer = document.createTextNode('\u200B ')
      const fragment = document.createDocumentFragment()
      fragment.append(chip, spacer)
      range.insertNode(fragment)
      setMentionOpen(false)
      requestAnimationFrame(() => {
        const after = document.createRange()
        after.setStartAfter(spacer)
        after.collapse(true)
        selection.removeAllRanges()
        selection.addRange(after)
        editor.focus()
        syncComposerInput()
      })
      return
    }
    const editor = inputRef.current
    const selection = window.getSelection()
    if (!editor || !selection?.rangeCount) return
    const range = selection.getRangeAt(0)
    if (range.startContainer.nodeType !== Node.TEXT_NODE) return
    const textNode = range.startContainer as Text
    const before = plannerTextBeforeCaret(editor)
    const parsed = parseMentionQuery(before)
    if (!parsed) return

    const mention = mentionTextFor(option, mentionFiles, currentFilePath)
    const start = range.startOffset - parsed.query.length - 1
    if (start < 0) return
    range.setStart(textNode, start)
    range.deleteContents()
    const chip = createPlannerMentionChip(option, mention)
    const spacer = document.createTextNode('\u200B ')
    const fragment = document.createDocumentFragment()
    fragment.append(chip, spacer)
    range.insertNode(fragment)
    setMentionOpen(false)
    requestAnimationFrame(() => {
      const after = document.createRange()
      after.setStartAfter(spacer)
      after.collapse(true)
      selection.removeAllRanges()
      selection.addRange(after)
      editor.focus()
      syncComposerInput()
    })
  }

  const syncComposerInput = () => {
    setInput(plannerInputData(inputRef.current).text)
  }

  const handleComposerInput = () => {
    const editor = inputRef.current
    if (!editor) return
    const { text } = plannerInputData(editor)
    setInput(text)
    const parsed = parseMentionQuery(plannerTextBeforeCaret(editor))
    if (!parsed) {
      setMentionOpen(false)
      return
    }
    setMentionQuery(parsed.query)
    setHighlightedMention((index) => Math.min(index, Math.max(mentionOptions.length - 1, 0)))
    setMentionOpen(true)
  }

  const setComposerText = (text: string) => {
    setInput(text)
    if (inputRef.current) inputRef.current.textContent = text
    setMentionOpen(false)
  }

  const handleComposerClick = (event: MouseEvent<HTMLDivElement>) => {
    const remove = (event.target as HTMLElement).closest('[data-planner-mention-remove]')
    if (!remove) return
    event.preventDefault()
    remove.closest('[data-planner-mention]')?.remove()
    syncComposerInput()
  }

  const handleComposerMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('[data-planner-mention-remove]')) {
      event.preventDefault()
    }
  }

  const handleComposerPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    event.preventDefault()
    document.execCommand('insertText', false, event.clipboardData.getData('text/plain'))
    handleComposerInput()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (mentionOpen && mentionOptions.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setHighlightedMention((index) => Math.min(index + 1, mentionOptions.length - 1))
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setHighlightedMention((index) => Math.max(index - 1, 0))
        return
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault()
        handleMentionSelect(mentionOptions[highlightedMention])
        return
      }
    }
    if (event.key === 'Escape' && mentionOpen) {
      event.preventDefault()
      setMentionOpen(false)
      return
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void handleSend()
    }
  }

  const hasThread = messages.length > 0 || isStreaming || isRestoring

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="max-w-[calc(100%-2rem)] sm:max-w-3xl w-full h-[80vh] max-h-[900px] p-0 gap-0 bg-[var(--bg)] border-[var(--border-subtle)] rounded-[16px] overflow-hidden font-sans flex flex-col"
      >
        <div className="shrink-0 flex items-center justify-between gap-3 px-4 py-3 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex items-center justify-center w-7 h-7 rounded-full bg-[var(--bg-hover)] text-[var(--accent-brown)] shrink-0">
              <Compass size={15} />
            </span>
            <div className="min-w-0">
              <DialogTitle className="text-[13px] text-[var(--text-heading)]">
                Plan the next scene
              </DialogTitle>
              <DialogDescription className="text-[10.5px] text-[var(--text-muted)] truncate">
                {currentFilePath ? currentFilePath.split('/').pop() : 'No file open'} · uses the current draft and your workspace context
              </DialogDescription>
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <Button variant="ghost" size="sm" onClick={handleNewPlan} className="text-[11px]">
              <Plus className="size-3.5" />
              New plan
            </Button>
            <DialogClose
              render={<Button variant="ghost" size="icon-sm" aria-label="Close planner" />}
            >
              <X className="size-4" />
            </DialogClose>
          </div>
        </div>

        <div className="min-h-0 flex-1 flex flex-col">
          {hasThread ? (
            <Chat>
              <MessageScroller>
                <MessageScrollerViewport>
                <ChatMessages className="gap-4 px-4 py-4 select-text">
                  {isRestoring && messages.length === 0 && (
                    <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                      <Loader2 className="size-3.5 animate-spin" />
                      Restoring your last plan…
                    </div>
                  )}

                  {messages.map((message) =>
                    message.role === 'user' ? (
                      <Message key={message.id} align="end">
                        <MessageContent>
                          <Bubble align="end" variant="muted" className="text-[var(--text)]">
                            <BubbleContent>
                              {renderPlannerMentions(message.content, mentionFiles)}
                            </BubbleContent>
                          </Bubble>
                        </MessageContent>
                      </Message>
                    ) : (
                      <Message key={message.id} className="group">
                        <MessageContent className="w-full">
                          {message.agent === 'drafter' && (
                            <div className="flex items-center gap-2">
                              <span className="w-fit rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[9px] font-medium uppercase tracking-wide text-[var(--text-muted)]">
                                Scene Drafter
                              </span>
                              <Button
                                variant="ghost"
                                size="xs"
                                className="text-[9px] text-[var(--text-muted)]"
                                onClick={() => setReplyAgent('planner')}
                                disabled={isStreaming}
                              >
                                Continue planning
                              </Button>
                            </div>
                          )}
                          {message.thinking && (
                            <details
                              open={message.incomplete}
                              className="text-[10px] text-[var(--text-muted)]"
                            >
                              <summary className="cursor-pointer select-none py-0.5">
                                {message.incomplete ? 'Thought process (no final plan)' : 'Thought process'}
                              </summary>
                              <pre className="mt-1 max-h-[320px] overflow-y-auto whitespace-pre-wrap font-mono leading-relaxed border-l border-[var(--border-subtle)] pl-3">
                                {message.thinking}
                              </pre>
                            </details>
                          )}
                          <AssistMarkdown className="assist-markdown">
                            {message.content}
                          </AssistMarkdown>
                           {message.agent === 'planner' && message.planReady && sceneWorkflow(message.content) !== 'restart' && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="mt-1 w-fit text-[10px]"
                              disabled={isStreaming || !draftEndpointId || !!input.trim()}
                              onClick={() => void handleSend(message)}
                              aria-label="Approve this plan and draft the scene"
                            >
                              <FilePenLine className="size-3.5" />
                              Draft this scene
                            </Button>
                          )}
                          <MessageFooter className="opacity-0 transition-opacity duration-200 group-hover:opacity-100">
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              onClick={() => void handleCopy(message)}
                              aria-label={message.agent === 'drafter' ? 'Copy scene draft' : 'Copy plan'}
                            >
                              {copiedId === message.id ? (
                                <Check className="text-green-600 dark:text-green-400" />
                              ) : (
                                <Copy />
                              )}
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              onClick={() => handleInsert(message)}
                              aria-label={message.agent === 'drafter' ? 'Insert scene draft at cursor' : 'Insert plan at cursor'}
                            >
                              <CornerDownLeft />
                            </Button>
                            {message.model && (
                              <span className="ml-1 text-[9.5px] text-[var(--text-muted)] truncate max-w-[220px]">
                                {message.model}
                              </span>
                            )}
                          </MessageFooter>
                        </MessageContent>
                      </Message>
                    ),
                  )}

                  {isStreaming && (
                    <Message className="group">
                      <MessageContent className="w-full">
                        {toolRows.length > 0 && (
                          <Trace className="gap-1">
                            {toolRows.map((row, i) => (
                              <TraceLine key={`tool-${i}`} className="text-[11px]">
                                <TraceIcon>
                                  <Wrench className="size-3.5 text-[var(--text-muted)]" />
                                </TraceIcon>
                                <TraceTitle>
                                  {row.tool}
                                  {row.detail ? ` ${row.detail}` : ''}
                                </TraceTitle>
                              </TraceLine>
                            ))}
                          </Trace>
                        )}
                        {subagentRows.map((row) => (
                          <div key={row.id} className="rounded-md border border-[var(--border-subtle)] px-2.5 py-2 text-[10px] text-[var(--text-muted)]">
                            <div className="flex items-center gap-2 font-medium text-[var(--text-heading)]">
                              {row.status === 'running' && <Loader2 className="size-3 animate-spin" />}
                              <span>{row.label}</span>
                              <span className="ml-auto text-[9px] uppercase tracking-wide">{row.status}</span>
                            </div>
                            {row.task && <div className="mt-1">{row.task}</div>}
                            {row.thinking && (
                              <details open className="mt-1">
                                <summary className="cursor-pointer">Thinking…</summary>
                                <pre className="mt-1 max-h-[180px] overflow-y-auto whitespace-pre-wrap border-l border-[var(--border-subtle)] pl-2 font-mono">{row.thinking}</pre>
                              </details>
                            )}
                            {row.output && <AssistMarkdown className="mt-1 assist-markdown">{row.output}</AssistMarkdown>}
                          </div>
                        ))}
                        {streamingThinking && (
                          <details open className="text-[10px] text-[var(--text-muted)]">
                            <summary className="cursor-pointer select-none py-0.5">Thinking…</summary>
                            <pre className="mt-1 max-h-[320px] overflow-y-auto whitespace-pre-wrap font-mono leading-relaxed border-l border-[var(--border-subtle)] pl-3">
                              {streamingThinking}
                            </pre>
                          </details>
                        )}
                        {streamingText ? (
                          <AssistMarkdown streaming className="assist-markdown">
                            {streamingText}
                          </AssistMarkdown>
                        ) : (
                          <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                            <Loader2 className="size-3.5 animate-spin" />
                            Planning the scene…
                          </div>
                        )}
                        {streamingModel && (
                          <span className="text-[9.5px] text-[var(--text-muted)]">
                            {streamingModel}
                          </span>
                        )}
                      </MessageContent>
                    </Message>
                  )}

                  {error && (
                    <div className="self-start rounded-[8px] border border-[var(--danger-muted)] bg-[var(--danger-bg)] px-2.5 py-2 text-[11px] text-[var(--danger)]">
                      {error}
                    </div>
                  )}

                  <div ref={endRef} />
                </ChatMessages>
                </MessageScrollerViewport>
              </MessageScroller>
            </Chat>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-10 text-center">
              <div className="flex items-center justify-center w-10 h-10 rounded-full bg-[var(--bg-hover)] text-[var(--accent-brown)]">
                <Compass size={18} />
              </div>
              <div className="max-w-[420px]">
                <p className="text-[15px] font-medium text-[var(--text-heading)] font-serif">
                  What happens next?
                </p>
                <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
                  Work through the next scene with the current draft, your characters, and your
                  notes. Ask for options, pressure-test a beat, or build a scene plan.
                </p>
              </div>
              <div className="flex max-w-[520px] flex-wrap justify-center gap-1.5">
                {SUGGESTIONS.map((suggestion) => (
                  <Button
                    key={suggestion}
                    variant="outline"
                    size="sm"
                    className="text-[10.5px]"
                    onClick={() => setComposerText(suggestion)}
                  >
                    {suggestion}
                  </Button>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="shrink-0 border-t border-[var(--border-subtle)] p-3">
          <InputGroup>
            {mentionOpen && (
              <div className="absolute inset-x-0 bottom-[calc(100%+0.5rem)] z-50 max-h-[min(360px,60vh)] overflow-y-auto overscroll-contain rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1 shadow-lg">
                {mentionOptions.length > 0 ? (
                  mentionOptions.map((option, index) => (
                    <button
                      key={option.kind === 'file' ? option.path : option.id}
                      data-scene-mention-index={index}
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => handleMentionSelect(option)}
                      onMouseEnter={() => setHighlightedMention(index)}
                      className={`flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left ${index === highlightedMention ? 'bg-[var(--bg-hover)]' : ''}`}
                    >
                      {option.kind === 'file' ? (
                        <>
                          <span className="truncate text-[11px] font-medium text-[var(--text)]">{option.name}</span>
                          <span className="truncate text-[10px] text-[var(--text-muted)]">{option.path}</span>
                        </>
                      ) : (
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate text-[11px] font-medium text-[var(--text)]">{option.label}</span>
                          <span className="truncate text-[10px] text-[var(--text-muted)]">{option.description}</span>
                        </span>
                      )}
                    </button>
                  ))
                ) : (
                  <div className="px-2 py-2 text-[11px] text-[var(--text-muted)]">
                     No matching files or actions
                  </div>
                )}
              </div>
            )}
            <div
              ref={inputRef}
              contentEditable
              role="textbox"
              aria-multiline="true"
              suppressContentEditableWarning
              onInput={handleComposerInput}
              onKeyDown={handleKeyDown}
              onClick={handleComposerClick}
              onMouseDown={handleComposerMouseDown}
              onPaste={handleComposerPaste}
              data-placeholder={replyAgent === 'drafter' ? 'Continue drafting…' : 'Plan the next scene…'}
              aria-label={replyAgent === 'drafter' ? 'Drafting agent message' : 'Planner message'}
              className="min-h-[52px] max-h-[180px] w-full flex-1 self-stretch overflow-y-auto whitespace-pre-wrap break-words bg-transparent px-3 py-2 text-left text-[12px] leading-relaxed text-[var(--text)] outline-none empty:before:pointer-events-none empty:before:text-[var(--text-muted)] empty:before:content-[attr(data-placeholder)]"
            />
            <InputGroupAddon align="block-end">
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <InputGroupButton
                      size="sm"
                      variant="outline"
                      className="max-w-[230px] justify-start gap-1.5"
                      aria-label={`Model: ${modelLabel}`}
                    >
                      <span className="truncate">{modelLabel}</span>
                      <ChevronDown className="size-3.5 opacity-60 shrink-0" />
                    </InputGroupButton>
                  }
                />
                <DropdownMenuContent align="start" side="top" className="w-64">
                  <DropdownMenuRadioGroup
                    value={resolvedChoice ? choiceKey(resolvedChoice) : ''}
                    onValueChange={(value) => {
                      const next = parseChoice(value)
                      if (next) setChoice(next)
                    }}
                  >
                    {endpoints.length > 0 && (
                      <DropdownMenuGroup>
                        <DropdownMenuLabel>Endpoints</DropdownMenuLabel>
                        {endpoints.map(([id, endpoint]) => (
                          <DropdownMenuRadioItem key={id} value={`endpoint:${id}`}>
                            <span className="flex min-w-0 flex-col">
                              <span className="truncate capitalize">{id.replace(/_/g, ' ')}</span>
                              <span className="truncate text-[10px] font-normal text-[var(--text-muted)]">
                                {endpoint.model || 'No model set'}
                              </span>
                            </span>
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuGroup>
                    )}
                    {endpoints.length > 0 && installedHarnesses.length > 0 && (
                      <DropdownMenuSeparator />
                    )}
                    {installedHarnesses.length > 0 && (
                      <DropdownMenuGroup>
                        <DropdownMenuLabel>Agents</DropdownMenuLabel>
                        {installedHarnesses.map((harness) => (
                          <DropdownMenuRadioItem key={harness.id} value={`harness:${harness.id}`}>
                            <span className="flex min-w-0 flex-col">
                              <span className="truncate">{harness.name}</span>
                              <span className="truncate text-[10px] font-normal text-[var(--text-muted)]">
                                {settings.harnesses?.[harness.id]?.model || 'Harness default model'}
                              </span>
                            </span>
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuGroup>
                    )}
                  </DropdownMenuRadioGroup>
                  {endpoints.length === 0 && installedHarnesses.length === 0 && (
                    <div className="px-2 py-1.5 text-[11px] text-[var(--text-muted)]">
                      No models configured.
                    </div>
                  )}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={openEndpointSettings}>
                    Manage endpoints
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={openHarnessSettings}>
                    Manage agent harnesses
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              {contextWindow && (
                <HoverCard>
                  <HoverCardTrigger
                    render={
                      <InputGroupButton
                        type="button"
                        size="sm"
                        variant="outline"
                        className="ml-auto gap-1.5 px-2 font-mono text-[10px]"
                        aria-label={`Planner context ${Math.round(contextPercent)}% used`}
                      />
                    }
                  >
                    <ChartNoAxesColumnIncreasing className="size-3" aria-hidden="true" />
                    <span>{Math.round(contextPercent)}%</span>
                  </HoverCardTrigger>
                  <HoverCardContent align="start" side="top" className="w-64 gap-3 p-3">
                    <div className="flex items-center justify-between gap-3 text-sm">
                      <span className="font-medium">Planner context</span>
                      <span className="text-muted-foreground">
                        {lastPromptTokens.toLocaleString()} / {contextWindow.toLocaleString()}
                      </span>
                    </div>
                    <Progress value={contextPercent} aria-label="Planner context used" />
                    <Context className="text-[var(--text-secondary)] leading-relaxed">
                      <div className="flex justify-between gap-4">
                        <ContextLabel>Last prompt:</ContextLabel>
                        <ContextValue className="text-[var(--text)]">
                          {lastPromptTokens.toLocaleString()} tokens
                        </ContextValue>
                      </div>
                      <div className="flex justify-between gap-4">
                        <ContextLabel>Last response:</ContextLabel>
                        <ContextValue className="text-[var(--text)]">
                          {lastCompletionTokens.toLocaleString()} tokens
                        </ContextValue>
                      </div>
                      <div className="flex justify-between gap-4">
                        <ContextLabel>Remaining:</ContextLabel>
                        <ContextValue className="text-[var(--text)]">
                          {Math.max(0, contextWindow - lastPromptTokens).toLocaleString()} tokens
                        </ContextValue>
                      </div>
                    </Context>
                  </HoverCardContent>
                </HoverCard>
              )}
              <CurrentStateButton className={contextWindow ? '' : 'ml-auto'} />
              {isStreaming ? (
                <InputGroupButton
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  className="rounded-full"
                  onClick={handleStop}
                  aria-label="Stop planning"
                >
                  <Square className="size-3.5" />
                </InputGroupButton>
              ) : (
                <InputGroupButton
                  type="button"
                  variant="default"
                  size="icon-sm"
                  className="rounded-full"
                  disabled={!input.trim() || !resolvedChoice}
                  onClick={() => void handleSend()}
                  aria-label="Send planner message"
                >
                  <ArrowUp className="size-4" />
                </InputGroupButton>
              )}
            </InputGroupAddon>
          </InputGroup>
          {!resolvedChoice && (
            <p className="mt-1.5 text-[10px] text-[var(--text-muted)]">
              Add an endpoint in Settings → Endpoints, or install an agent harness to start planning.
            </p>
          )}
          {resolvedChoice && (
            <p className="mt-1.5 text-[10px] text-[var(--text-muted)]">
              Type @ to attach a workspace reference, such as @general. Replying to the Scene {replyAgent === 'drafter' ? 'Drafter' : 'Planner'}.
            </p>
          )}
        </div>
        {clarification && (
          <AgentQuestionnaire
            key={clarification.id}
            questions={clarification.questions}
            answers={clarificationAnswers}
            open
            mode={replyAgent === 'drafter' ? 'planner_draft' : 'planner'}
            onOpenChange={(next) => { if (!next) setClarification(null) }}
            onAnswer={(id, answer) => setClarificationAnswers((answers) => ({ ...answers, [id]: answer }))}
            onCancel={() => {
              setClarification(null)
              void apiFetch(`${API_BASE}/api/assist/simple/stop/${sessionId}`, { method: 'POST' }).catch(() => undefined)
            }}
            onSubmit={() => {
              const message = clarification.message
              const pending = clarification
              setClarification(null)
              void handleSend(undefined, message, pending, clarificationAnswers)
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
