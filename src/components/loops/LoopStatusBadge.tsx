import { Activity, CheckCircle2, Clock3, CircleAlert, LoaderCircle, XCircle } from 'lucide-react'
import { Badge } from '@/components/ui/badge'

export type LoopStatus = 'scheduled' | 'queued' | 'running' | 'needs_input' | 'ready' | 'failed' | 'cancelled' | 'accepted' | 'rejected' | 'missed'

const STATUS_META: Record<LoopStatus, { label: string; icon: typeof Activity; tone: string }> = {
  scheduled: { label: 'Scheduled', icon: Clock3, tone: 'text-muted-foreground' },
  queued: { label: 'Queued', icon: Clock3, tone: 'text-muted-foreground' },
  running: { label: 'Running', icon: LoaderCircle, tone: 'text-primary' },
  needs_input: { label: 'Needs decision', icon: CircleAlert, tone: 'text-amber-700 dark:text-amber-300' },
  ready: { label: 'Ready for review', icon: CheckCircle2, tone: 'text-emerald-700 dark:text-emerald-300' },
  failed: { label: 'Failed', icon: CircleAlert, tone: 'text-destructive' },
  cancelled: { label: 'Cancelled', icon: XCircle, tone: 'text-muted-foreground' },
  accepted: { label: 'Accepted', icon: CheckCircle2, tone: 'text-muted-foreground' },
  rejected: { label: 'Rejected', icon: XCircle, tone: 'text-muted-foreground' },
  missed: { label: 'Missed', icon: CircleAlert, tone: 'text-amber-700 dark:text-amber-300' },
}

export function LoopStatusBadge({ status, compact = false }: { status: LoopStatus; compact?: boolean }) {
  const meta = STATUS_META[status]
  const Icon = meta.icon
  return (
    <Badge variant="outline" className={`gap-1 ${meta.tone}`} aria-label={`Writing loop: ${meta.label}`}>
      <Icon aria-hidden="true" className={`size-3 ${status === 'running' ? 'animate-spin' : ''}`} />
      {!compact && meta.label}
    </Badge>
  )
}

