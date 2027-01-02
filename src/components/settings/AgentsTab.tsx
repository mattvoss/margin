import { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, Loader2 } from 'lucide-react'
import type { AppSettings } from '../../stores/settingsStore'
import { API_BASE, apiFetch } from '../../lib/api'
import {
  AGENT_DEFINITIONS,
  agentSettingsFor,
  defaultAgentSettings,
  type AgentMode,
  type AgentSettings,
  type ThinkingLevel,
  DEFAULT_AGENT_MODEL_REF,
} from '../../lib/agents'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { SectionLabel, SectionCard, Toggle } from './shared'
import { toast } from '../../stores/toastStore'

const MODES: Array<{ id: AgentMode; label: string }> = [
  { id: 'write', label: 'Write' },
  { id: 'edit', label: 'Edit' },
  { id: 'chat', label: 'Chat' },
  { id: 'loop', label: 'Writing loop' },
]

export function AgentsSettings({
  settings,
  updateSettings,
}: {
  settings: AppSettings
  updateSettings: (u: Partial<AppSettings>) => void
}) {
  const [mode, setMode] = useState<AgentMode>('write')
  const [open, setOpen] = useState<Record<string, boolean>>({})

  const updateAgent = (agentMode: AgentMode, id: string, patch: Partial<AgentSettings>) => {
    const current = settings.agents ?? defaultAgentSettings()
    const nextMode = { ...(current[agentMode] ?? {}), [id]: { ...agentSettingsFor(settings, agentMode, id), ...patch } }
    updateSettings({ agents: { ...current, [agentMode]: nextMode } })
  }

  const modeDefinitions = (agentMode: AgentMode) => agentMode === 'loop'
    ? AGENT_DEFINITIONS.filter((definition) => definition.id.startsWith('loop-'))
    : AGENT_DEFINITIONS.filter((definition) => !definition.id.startsWith('loop-'))

  const enabledCount = (agentMode: AgentMode) => modeDefinitions(agentMode)
    .filter((definition) => agentSettingsFor(settings, agentMode, definition.id).enabled).length

  return (
    <div className="flex flex-col gap-6">
      <section>
        <SectionLabel description="Choose which agents run in each mode and configure their model behavior. Writing-loop roles use AI SDK model endpoints, not CLI harnesses. Configure loop defaults on the Writing loop tab.">
          Agents
        </SectionLabel>
        <Tabs value={mode} onValueChange={(value) => setMode(value as AgentMode)}>
          <TabsList variant="line" className="mb-3 w-full">
            {MODES.map((item) => (
              <TabsTrigger key={item.id} value={item.id} className="text-[12px]">
                {item.label} · {enabledCount(item.id)}/{AGENT_DEFINITIONS.length}
              </TabsTrigger>
            ))}
          </TabsList>
          {MODES.map((item) => (
            <TabsContent key={item.id} value={item.id} className="mt-0">
              <SectionCard>
              {modeDefinitions(item.id).map((definition) => {
                  const agent = agentSettingsFor(settings, item.id, definition.id)
                  return (
                    <AgentRow
                      key={definition.id}
                      definition={definition}
                      mode={item.id}
                      settings={agent}
                      open={!!open[`${item.id}:${definition.id}`]}
                      onOpenChange={(next) => setOpen((previous) => ({ ...previous, [`${item.id}:${definition.id}`]: next }))}
                      onChange={(patch) => updateAgent(item.id, definition.id, patch)}
                      appSettings={settings}
                    />
                  )
                })}
              </SectionCard>
            </TabsContent>
          ))}
        </Tabs>
      </section>
    </div>
  )
}

function AgentRow({ definition, mode, settings, open, onOpenChange, onChange, appSettings }: {
  definition: (typeof AGENT_DEFINITIONS)[number]
  mode: AgentMode
  settings: AgentSettings
  open: boolean
  onOpenChange: (open: boolean) => void
  onChange: (patch: Partial<AgentSettings>) => void
  appSettings: AppSettings
}) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <div className={`transition-colors ${settings.enabled ? '' : 'opacity-60'}`}>
        <div className="flex items-center gap-3 px-4 py-3">
          <CollapsibleTrigger className="flex min-w-0 flex-1 items-center gap-2 text-left">
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <span className="min-w-0">
              <span className="block text-[13px] font-medium text-[var(--text-heading)]">{definition.label}</span>
              <span className="block text-[11px] text-[var(--text-secondary)]">{definition.description}</span>
            </span>
          </CollapsibleTrigger>
          <Toggle checked={settings.enabled} onChange={(enabled) => onChange({ enabled })} label={`Enable ${definition.label}`} />
        </div>
        <CollapsibleContent>
          <AgentConfiguration definition={definition} mode={mode} settings={settings} appSettings={appSettings} onChange={onChange} />
        </CollapsibleContent>
      </div>
    </Collapsible>
  )
}

function AgentConfiguration({ definition, mode, settings, appSettings, onChange }: {
  definition: (typeof AGENT_DEFINITIONS)[number]
  mode: AgentMode
  settings: AgentSettings
  appSettings: AppSettings
  onChange: (patch: Partial<AgentSettings>) => void
}) {
  const [prompt, setPrompt] = useState('')
  const [savedPrompt, setSavedPrompt] = useState('')
  const [loadingPrompt, setLoadingPrompt] = useState(false)
  const [savingPrompt, setSavingPrompt] = useState(false)

  useEffect(() => {
    if (!definition.promptFile) return
    let active = true
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoadingPrompt(true)
    apiFetch(`${API_BASE}/api/assist/prompts/${encodeURIComponent(definition.promptFile)}`)
      .then((response) => {
        if (!response.ok) throw new Error(`Could not load ${definition.promptFile}`)
        return response.json() as Promise<{ content?: string }>
      })
      .then((data) => {
        if (active) {
          setPrompt(data.content ?? '')
          setSavedPrompt(data.content ?? '')
        }
      })
      .catch((error) => toast.error((error as Error).message))
      .finally(() => { if (active) setLoadingPrompt(false) })
    return () => { active = false }
  }, [definition.promptFile])

  const savePrompt = async () => {
    if (!definition.promptFile || prompt === savedPrompt) return
    setSavingPrompt(true)
    try {
      const response = await apiFetch(`${API_BASE}/api/assist/prompts/${encodeURIComponent(definition.promptFile)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: prompt }),
      })
      if (!response.ok) throw new Error('Prompt save failed')
      setSavedPrompt(prompt)
      toast.success('Prompt saved.')
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setSavingPrompt(false)
    }
  }

  const modelOptions = [
    { value: DEFAULT_AGENT_MODEL_REF, label: 'Default model (currently selected)' },
    ...Object.entries(appSettings.endpoints ?? {}).map(([id, endpoint]) => ({
      value: `endpoint:${id}`,
      label: `Endpoint · ${id.replace(/_/g, ' ')} · ${endpoint.model || 'configured model'}`,
    })),
    ...(mode === 'loop' ? [] : Object.entries(appSettings.harnesses ?? {}).map(([id, harness]) => ({
      value: `harness:${id}`,
      label: `Harness · ${id.replace(/_/g, ' ')}${harness.model ? ` · ${harness.model}` : ''}`,
    }))),
  ]
  const modelRef = settings.model_ref || DEFAULT_AGENT_MODEL_REF

  return (
    <div className="border-t border-[var(--border-subtle)]/60 px-4 py-4">
      {definition.promptFile && (
        <div className="mb-4">
          <label className="mb-1 block text-[12px] font-medium text-[var(--text-heading)]">Prompt</label>
          {loadingPrompt ? <Loader2 size={14} className="animate-spin text-[var(--text-muted)]" /> : (
            <>
              <textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} className="min-h-[150px] w-full resize-y rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-input)] p-2 text-[11px] leading-relaxed text-[var(--text)] outline-none focus:border-[var(--text-secondary)]" />
              <div className="mt-2 flex justify-end">
                <button type="button" onClick={() => void savePrompt()} disabled={savingPrompt || prompt === savedPrompt} className="rounded-[7px] bg-[var(--accent-brown)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-inverse)] disabled:opacity-50">
                  {savingPrompt ? 'Saving…' : 'Save prompt'}
                </button>
              </div>
            </>
          )}
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-[12px] text-[var(--text-secondary)]">{mode === 'loop' ? 'AI SDK model' : 'Model or harness'}<select value={modelRef} onChange={(event) => onChange({ model_ref: event.target.value, model: undefined })} className="mt-1 w-full rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1.5 text-[12px] text-[var(--text)]">{modelOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
        <label className="text-[12px] text-[var(--text-secondary)]">Temperature <span className="text-[var(--text)]">{settings.temperature.toFixed(2)}</span><input type="range" min="0" max="2" step="0.05" value={settings.temperature} onChange={(event) => onChange({ temperature: Number(event.target.value) })} className="mt-2 w-full" /></label>
        <div className="flex items-center justify-between rounded-[7px] border border-[var(--border-subtle)] px-2 py-2 text-[12px] text-[var(--text-secondary)]"><span>Thinking enabled</span><Toggle checked={settings.thinking_enabled} onChange={(thinking_enabled) => onChange({ thinking_enabled })} label={`Enable thinking for ${definition.label}`} /></div>
        {settings.thinking_enabled && <label className="text-[12px] text-[var(--text-secondary)]">Thinking level<select value={settings.thinking_level} onChange={(event) => onChange({ thinking_level: event.target.value as ThinkingLevel })} className="mt-1 w-full rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1.5 text-[12px] text-[var(--text)]"><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></label>}
      </div>
    </div>
  )
}
