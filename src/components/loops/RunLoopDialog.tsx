import { useMemo, useState } from 'react'
import { CalendarClock, FileText, LoaderCircle, Play, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { API_BASE, apiFetch } from '../../lib/api'
import { workspacePayload } from '../../lib/workspace'
import { useEditorStore } from '../../stores/editorStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { toast } from '../../stores/toastStore'
import type { AgentSettings } from '../../lib/agents'

type ArtifactType = 'chapter' | 'outline' | 'premise' | 'world' | 'nonfiction'
const EMPTY_LOOP_AGENTS: Record<string, AgentSettings> = {}

const ARTIFACT_TYPES: Array<{ value: ArtifactType; label: string }> = [
  { value: 'chapter', label: 'Chapter or scene' },
  { value: 'outline', label: 'Outline or beat sheet' },
  { value: 'premise', label: 'Premise or pitch' },
  { value: 'world', label: 'World or character notes' },
  { value: 'nonfiction', label: 'Nonfiction' },
]

function inferType(path: string): ArtifactType {
  const lower = path.toLowerCase()
  if (lower.includes('chapter') || lower.includes('/chapters/')) return 'chapter'
  if (lower.includes('outline') || lower.includes('/plans/')) return 'outline'
  if (lower.includes('premise') || lower.includes('pitch')) return 'premise'
  if (lower.includes('/world/') || lower.includes('/characters/')) return 'world'
  return 'nonfiction'
}

function timezoneGuess(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

export function RunLoopDialog({
  artifactPath,
  workspace,
  open,
  onOpenChange,
  onCreated,
}: {
  artifactPath: string | null
  workspace: ReturnType<typeof workspacePayload>
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated?: (id: string) => void
}) {
  const content = useEditorStore((state) => state.content)
  const hasUnsavedChanges = useEditorStore((state) => {
    const file = state.openedFiles.find((openedFile) => openedFile.path === state.currentFilePath)
    return Boolean(file && (state.isSaving || state.content !== file.originalContent))
  })
  const agents = useSettingsStore((state) => state.settings.agents)
  const loopAgents = agents?.loop ?? EMPTY_LOOP_AGENTS
  const roleModelRefs = Object.fromEntries(
    Object.entries(loopAgents)
      .filter(([id, config]) => id.startsWith('loop-') && Boolean(config.model_ref || config.model))
      .map(([id, config]) => [id.slice('loop-'.length), config.model_ref || config.model || '']),
  )
  const [artifactType, setArtifactType] = useState<ArtifactType>(() => inferType(artifactPath ?? ''))
  const [brief, setBrief] = useState('')
  const [fixed, setFixed] = useState('')
  const [openChoices, setOpenChoices] = useState('')
  const [targetReader, setTargetReader] = useState('')
  const [roundCap, setRoundCap] = useState('2')
  const [scheduleMode, setScheduleMode] = useState<'now' | 'once'>('now')
  const [scheduledAt, setScheduledAt] = useState('')
  const [timezone] = useState(timezoneGuess)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const destination = useMemo(() => artifactPath ? `.work/drafts/<loop-id>/${artifactPath}` : '.work/drafts/<loop-id>/…', [artifactPath])
  const isNonfiction = artifactType === 'nonfiction'

  const submit = async () => {
    if (!artifactPath) return
    if (!brief.trim()) {
      setError('Describe the goal for this writing loop.')
      return
    }
    if (scheduleMode === 'once' && !scheduledAt) {
      setError('Choose a date and time for the scheduled loop.')
      return
    }
    const scheduledDate = scheduleMode === 'once' ? new Date(scheduledAt) : null
    if (scheduledDate && !Number.isFinite(scheduledDate.getTime())) {
      setError('Choose a valid date and time for the scheduled loop.')
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      let schedule: { kind: 'now' } | { kind: 'once'; at: string; timezone: string } = { kind: 'now' }
      if (scheduleMode === 'once' && scheduledDate) {
        schedule = { kind: 'once', at: scheduledDate.toISOString(), timezone }
      }
      const response = await apiFetch(`${API_BASE}/api/loops`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          artifactPath,
          unsavedChanges: hasUnsavedChanges,
          artifactType,
          brief: brief.trim(),
          fixed: fixed.trim(),
          open: openChoices.trim(),
          targetReader: isNonfiction ? targetReader.trim() : '',
          roundCap: Math.max(1, Math.min(5, Number(roundCap) || 2)),
          schedule,
          roleModelRefs,
          ...workspace,
        }),
      })
      const raw: unknown = await response.json().catch(() => ({}))
      const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as { job?: { id?: string }; detail?: string } : {}
      if (!response.ok) {
        if (typeof data.detail === 'string') throw new Error(data.detail)
        throw new Error(`Could not start loop (${response.status}).`)
      }
      if (data.job?.id) onCreated?.(data.job.id)
      toast.success(scheduleMode === 'now' ? 'Writing loop started' : 'Writing loop scheduled')
      setBrief('')
      onOpenChange(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[min(90vh,760px)] max-w-2xl sm:max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Run writing loop</DialogTitle>
          <DialogDescription>Margin will draft and independently review a separate copy. Your document stays unchanged until you accept it.</DialogDescription>
        </DialogHeader>

        {!artifactPath ? (
          <div className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">Open a Markdown document to start a writing loop.</div>
        ) : (
          <div className="space-y-4">
            <div className="rounded-md border border-border bg-muted/30 px-3 py-2.5">
              <div className="flex items-center gap-2 text-sm font-medium"><FileText className="size-4 text-muted-foreground" />{artifactPath}</div>
              <p className="mt-1 truncate text-xs text-muted-foreground">Draft destination · {destination}</p>
              <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{content.trim().slice(0, 170)}</p>
            </div>
            {hasUnsavedChanges && <p className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-xs text-amber-900 dark:text-amber-200" role="alert">Wait for the current document to save before starting a loop. The loop snapshots the saved file, not the editor buffer.</p>}

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="loop-artifact-type">Artifact type</Label>
                <Select value={artifactType} onValueChange={(v) => { if (v) setArtifactType(v as ArtifactType) }}>
                  <SelectTrigger id="loop-artifact-type" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>{ARTIFACT_TYPES.map((type) => <SelectItem key={type.value} value={type.value}>{type.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="loop-round-cap">Maximum review rounds</Label>
                <Select value={roundCap} onValueChange={(v) => { if (v) setRoundCap(v) }}>
                  <SelectTrigger id="loop-round-cap" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>{['1', '2', '3', '4', '5'].map((n) => <SelectItem key={n} value={n}>{n} {n === '1' ? 'round' : 'rounds'}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-2 rounded-md border border-border p-3">
              <p className="text-sm font-medium">Role models</p>
              <p className="text-xs text-muted-foreground">Optional per-run overrides. Defaults come from Settings → Agents → Writing loop.</p>
              {Object.entries(roleModelRefs).map(([role, modelRef]) => (
                <p key={role} className="text-xs text-muted-foreground">{role.replace('loop-', '')}: {String(modelRef)}</p>
              ))}
              {Object.keys(roleModelRefs).length === 0 && <p className="text-xs text-muted-foreground">Using configured loop role defaults.</p>}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="loop-brief">Goal and reader effect <span className="text-destructive">*</span></Label>
              <Textarea id="loop-brief" value={brief} onChange={(e) => setBrief(e.target.value)} placeholder="What should this piece do for its reader? Which objective defects should the loop address?" rows={4} />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="loop-fixed">Fixed — preserve</Label>
                <Textarea id="loop-fixed" value={fixed} onChange={(e) => setFixed(e.target.value)} placeholder="Confirmed beats, canon, voice, details to keep" rows={3} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="loop-open">Open — may change</Label>
                <Textarea id="loop-open" value={openChoices} onChange={(e) => setOpenChoices(e.target.value)} placeholder="Areas where the writer may revise or propose options" rows={3} />
              </div>
            </div>
            {isNonfiction && <div className="space-y-1.5"><Label htmlFor="loop-reader">Target reader and their job</Label><Textarea id="loop-reader" value={targetReader} onChange={(e) => setTargetReader(e.target.value)} placeholder="Who is the reader, what do they need to do, and what do they already know?" rows={2} /></div>}

            <div className="space-y-2">
              <Label>Start</Label>
              <div className="flex gap-2">
                <Button type="button" size="sm" variant={scheduleMode === 'now' ? 'default' : 'outline'} onClick={() => setScheduleMode('now')}><Play className="size-3.5" /> Start now</Button>
                <Button type="button" size="sm" variant={scheduleMode === 'once' ? 'default' : 'outline'} onClick={() => setScheduleMode('once')}><CalendarClock className="size-3.5" /> Schedule</Button>
              </div>
              {scheduleMode === 'once' && (
                <div className="space-y-1.5">
                  <Label htmlFor="loop-schedule-time">Date and time (IANA timezone)</Label>
                  <Input id="loop-schedule-time" type="datetime-local" value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} />
                  <p className="text-xs text-muted-foreground">Timezone: {timezone}</p>
                  <p className="text-xs text-muted-foreground">Margin must be running when the scheduled time arrives.</p>
                </div>
              )}
            </div>
            <div className="flex items-start gap-2 rounded-md border border-border bg-muted/20 p-3 text-xs text-muted-foreground"><ShieldCheck className="mt-0.5 size-4 shrink-0" /><span>Loop agents can read the workspace but write prose only into this loop’s hidden `.work/` draft. The original is updated only after you accept.</span></div>
            {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>Cancel</Button>
          {artifactPath && <Button onClick={() => void submit()} disabled={submitting || !brief.trim() || hasUnsavedChanges}>{submitting && <LoaderCircle className="size-4 animate-spin" />}{scheduleMode === 'now' ? 'Start loop' : 'Schedule loop'}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

