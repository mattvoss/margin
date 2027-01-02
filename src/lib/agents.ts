export type AgentMode = 'write' | 'edit' | 'chat' | 'loop'
export type ThinkingLevel = 'low' | 'medium' | 'high'

export interface AgentSettings {
  enabled: boolean
  model_ref?: string
  endpoint_id?: string
  model?: string
  thinking_enabled: boolean
  thinking_level: ThinkingLevel
  temperature: number
}

export type AgentSettingsByMode = Record<AgentMode, Record<string, AgentSettings>>
export const DEFAULT_AGENT_MODEL_REF = 'default'

export interface AgentDefinition {
  id: string
  label: string
  description: string
  promptFile?: string
  required?: boolean
}

export const AGENT_DEFINITIONS: readonly AgentDefinition[] = [
  { id: 'plan', label: 'Scene Plan', description: 'Plans the scene and its constraints.', required: false },
  { id: 'characters', label: 'Characters', description: 'Checks character goals, behavior, and continuity.' },
  { id: 'clothing', label: 'Physical Detail', description: 'Checks relevant appearance and physical continuity.' },
  { id: 'speech', label: 'Dialogue', description: 'Plans dialogue, voice, and subtext.' },
  { id: 'plot', label: 'Plot Continuity', description: 'Checks causality, stakes, and escalation.' },
  { id: 'prose', label: 'Prose Writer', description: 'Writes the finished scene.', required: true },
  { id: 'clarification', label: 'Clarification', description: 'Asks questions when a writing request needs decisions.' },
  { id: 'evaluator', label: 'Prose Evaluator', description: 'Reviews generated prose and identifies actionable issues.' },
  { id: 'rewriter', label: 'Automatic Rewriter', description: 'Applies supported evaluation findings to generated prose.' },
  { id: 'planner', label: 'Edit Planner', description: 'Chooses context, asks material clarifying questions, and refines the edit request.', promptFile: 'simple-planner.md' },
  { id: 'writer', label: 'Editor', description: 'Asks about material ambiguity when needed and writes the replacement passage.', promptFile: 'simple-writer.md', required: true },
  { id: 'chat', label: 'Chat', description: 'Answers, asks useful clarifying questions, and converses without editing.', promptFile: 'simple-chat.md', required: true },
  { id: 'loop-writer', label: 'Loop Writer', description: 'Drafts and revises in the hidden loop draft tree.' },
  { id: 'loop-critic', label: 'Loop Critic', description: 'Reviews full draft, intent, style, and relevant canon.' },
  { id: 'loop-reader-sim', label: 'Blind Reader', description: 'Reads clean prose without plans, notes, or workspace tools.' },
  { id: 'loop-character-sim', label: 'Character Simulator', description: 'Checks POV-limited character motive and knowledge.' },
  { id: 'loop-cold-reader', label: 'Cold Reader', description: 'Checks nonfiction comprehension for the target reader.' },
  { id: 'loop-preflight', label: 'Loop Pre-flight', description: 'Checks outline/reader-job prerequisites before drafting.' },
]

const DEFAULTS: Record<AgentMode, Record<string, Omit<AgentSettings, 'endpoint_id' | 'model'>>> = {
  write: {
    plan: { enabled: true, thinking_enabled: true, thinking_level: 'medium', temperature: 0.35 },
    characters: { enabled: true, thinking_enabled: true, thinking_level: 'medium', temperature: 0.35 },
    clothing: { enabled: true, thinking_enabled: true, thinking_level: 'medium', temperature: 0.35 },
    speech: { enabled: true, thinking_enabled: true, thinking_level: 'medium', temperature: 0.35 },
    plot: { enabled: true, thinking_enabled: true, thinking_level: 'medium', temperature: 0.35 },
    prose: { enabled: true, thinking_enabled: true, thinking_level: 'high', temperature: 0.8 },
    clarification: { enabled: true, thinking_enabled: false, thinking_level: 'low', temperature: 0.2 },
    evaluator: { enabled: true, thinking_enabled: false, thinking_level: 'low', temperature: 0.1 },
    rewriter: { enabled: true, thinking_enabled: false, thinking_level: 'low', temperature: 0.1 },
  },
  edit: {
    planner: { enabled: true, thinking_enabled: true, thinking_level: 'medium', temperature: 0.3 },
    writer: { enabled: true, thinking_enabled: true, thinking_level: 'medium', temperature: 0.7 },
  },
  chat: {
    chat: { enabled: true, thinking_enabled: true, thinking_level: 'medium', temperature: 0.7 },
  },
  loop: {
    'loop-writer': { enabled: true, thinking_enabled: true, thinking_level: 'high', temperature: 0.7 },
    'loop-critic': { enabled: true, thinking_enabled: true, thinking_level: 'high', temperature: 0.25 },
    'loop-reader-sim': { enabled: true, thinking_enabled: true, thinking_level: 'medium', temperature: 0.55 },
    'loop-character-sim': { enabled: true, thinking_enabled: true, thinking_level: 'medium', temperature: 0.4 },
    'loop-cold-reader': { enabled: true, thinking_enabled: true, thinking_level: 'medium', temperature: 0.4 },
    'loop-preflight': { enabled: true, thinking_enabled: true, thinking_level: 'medium', temperature: 0.3 },
  },
}

export function defaultAgentSettings(): AgentSettingsByMode {
  return Object.fromEntries((Object.keys(DEFAULTS) as AgentMode[]).map((mode) => [
    mode,
    Object.fromEntries(Object.entries(DEFAULTS[mode]).map(([id, value]) => [id, { ...value }])),
  ])) as AgentSettingsByMode
}

const AGENT_MODES: AgentMode[] = ['write', 'edit', 'chat', 'loop']

/** Defaults for an agent enabled in a mode where it is not a built-in default. */
const FALLBACK_AGENT_DEFAULT: Omit<AgentSettings, 'endpoint_id' | 'model'> = {
  enabled: false, thinking_enabled: false, thinking_level: 'medium', temperature: 0.7,
}

function normalizeAgentValue(
  base: Omit<AgentSettings, 'endpoint_id' | 'model'>,
  value: Record<string, unknown>,
): AgentSettings {
  const level = value.thinking_level
  return {
    ...base,
    enabled: typeof value.enabled === 'boolean' ? value.enabled : base.enabled,
    thinking_enabled: typeof value.thinking_enabled === 'boolean' ? value.thinking_enabled : base.thinking_enabled,
    thinking_level: level === 'low' || level === 'medium' || level === 'high' ? level : base.thinking_level,
    temperature: typeof value.temperature === 'number' && Number.isFinite(value.temperature)
      ? Math.min(2, Math.max(0, value.temperature))
      : base.temperature,
    ...(typeof value.endpoint_id === 'string' ? { endpoint_id: value.endpoint_id } : {}),
    ...(typeof value.model === 'string' ? { model: value.model } : {}),
    ...(typeof value.model_ref === 'string' && value.model_ref.trim() ? { model_ref: value.model_ref } : {}),
  }
}

export function normalizeAgentSettings(input: unknown): AgentSettingsByMode {
  const source = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  const result = defaultAgentSettings()
  for (const mode of AGENT_MODES) {
    const modeSource = source[mode]
    const stored = modeSource && typeof modeSource === 'object' ? modeSource as Record<string, unknown> : {}
    // Agents are mode-agnostic: every mode keeps its default agents plus any
    // agent the user explicitly enabled for it, so union the id sets.
    const ids = new Set<string>([...Object.keys(result[mode]), ...Object.keys(stored)])
    for (const id of ids) {
      const base = result[mode][id] ?? FALLBACK_AGENT_DEFAULT
      const value = stored[id] && typeof stored[id] === 'object' ? stored[id] as Record<string, unknown> : {}
      result[mode] = { ...result[mode], [id]: normalizeAgentValue(base, value) }
    }
  }
  return result
}

export function agentSettingsFor(
  settings: Record<string, unknown>,
  mode: AgentMode,
  id: string,
): AgentSettings {
  return normalizeAgentSettings(settings.agents)[mode][id] ?? {
    enabled: false, thinking_enabled: false, thinking_level: 'medium', temperature: 0.7,
  }
}

export function resolveAgentModel(
  settings: { agents?: unknown; endpoints?: Record<string, { model?: string }>; harnesses?: Record<string, { model?: string }> },
  config: AgentSettings,
  fallbackModel: string,
): string {
  const ref = config.model_ref || DEFAULT_AGENT_MODEL_REF
  if (ref === DEFAULT_AGENT_MODEL_REF) return fallbackModel
  if (ref.startsWith('endpoint:')) return settings.endpoints?.[ref.slice('endpoint:'.length)]?.model?.trim() || fallbackModel
  if (ref.startsWith('harness:')) return settings.harnesses?.[ref.slice('harness:'.length)]?.model?.trim() || fallbackModel
  return config.model?.trim() || fallbackModel
}
