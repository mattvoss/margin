import { useMemo, useState } from 'react'
import { Check, Columns2, FileText, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { buildParagraphDiff, type ParagraphDiffPart } from '@/lib/paragraphDiff'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'

export interface DiffPaneProps {
  original: string
  proposed: string
  title?: string
  isLoading?: boolean
  readOnly?: boolean
  stale?: boolean
  conflicts?: number
  error?: string | null
  invalidDraft?: boolean
  onAccept?: () => void | Promise<void>
  onReject?: () => void | Promise<void>
  onConfirmStale?: () => void | Promise<void>
  onPreviewRefresh?: () => void | Promise<void>
  onToggleCleanRead?: () => void
  cleanReadEnabled?: boolean
  onClose?: () => void
  /** When true, the draft is shown from a finished (accepted/rejected) job whose
   * working draft tree is gone; the UI is read-only and notes the history. */
  historical?: boolean
}

/** Focused, accessible review pane for an unaccepted loop draft. */
export function DiffPane({
  original,
  proposed,
  title = 'Draft review',
  isLoading = false,
  readOnly = false,
  stale = false,
  conflicts = 0,
  error,
  invalidDraft = false,
  onAccept,
  onReject,
  onConfirmStale,
  onPreviewRefresh,
  onToggleCleanRead,
  cleanReadEnabled = false,
  onClose,
  historical = false,
}: DiffPaneProps) {
  const [view, setView] = useState('unified')
  const [confirmAction, setConfirmAction] = useState<'accept' | 'reject' | 'stale' | null>(null)
  const diff = useMemo(() => buildParagraphDiff(original, proposed), [original, proposed])
  const changed = diff.filter((part) => part.kind !== 'equal')

  return (
    <section aria-label={title} className="flex h-full min-h-0 flex-col border-l border-border bg-background">
      <header className="flex items-center justify-between gap-3 px-4 py-3">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold">{title}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {isLoading ? 'Loading draft…' : `${changed.length} changed text segments`}
            {conflicts > 0 ? ` · ${conflicts} overlapping edit${conflicts === 1 ? '' : 's'}` : ''}
          </p>
        </div>
        {onClose && <Button aria-label="Close draft review" variant="ghost" size="icon-sm" onClick={onClose}><X /></Button>}
      </header>
      <Separator />
      {historical && (
        <div className="mx-4 mt-3 rounded-md border border-blue-500/30 bg-blue-500/10 p-3 text-sm" role="status">
          <strong className="font-medium">Historical draft.</strong>
          <p className="mt-1 text-xs text-muted-foreground">This loop was accepted or rejected, so the working draft was removed. The proposed text above was captured in the handback and is shown here read-only so you can review what was produced.</p>
        </div>
      )}
      {stale && (
        <div className="mx-4 mt-3 rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-sm" role="alert">
          <strong className="font-medium">The live document changed while this loop ran.</strong>
          <p className="mt-1 text-xs text-muted-foreground">Review the merged preview before confirming. Nothing is written until you accept.</p>
          {onPreviewRefresh && <Button className="mt-2" size="sm" variant="outline" onClick={() => void onPreviewRefresh()}>Refresh merge preview</Button>}
        </div>
      )}
      {error && <p className="mx-4 mt-3 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" role="alert">{error}</p>}
      {invalidDraft && (
        <div className="mx-4 mt-3 rounded-md border border-red-500/30 bg-red-500/10 p-3 text-sm" role="alert">
          <strong className="font-medium">This draft is not valid for accepting.</strong>
          <p className="mt-1 text-xs text-muted-foreground">The draft is empty or deletes most of your source text. Review the raw content below, then reject this loop or rerun it.</p>
        </div>
      )}
      <Tabs value={view} onValueChange={(value) => { if (value) setView(value) }} className="min-h-0 flex-1 gap-0">
        <div className="flex items-center justify-between border-b border-border px-4 py-2">
          <TabsList variant="line" aria-label="Diff display mode">
            <TabsTrigger value="unified"><FileText className="mr-1 size-3.5" /> Unified</TabsTrigger>
            <TabsTrigger value="split"><Columns2 className="mr-1 size-3.5" /> Split</TabsTrigger>
          </TabsList>
          <div className="flex items-center gap-3">
            {onToggleCleanRead && <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground"><input type="checkbox" checked={cleanReadEnabled} onChange={onToggleCleanRead} /> Blind-reader clean read</label>}
            <span className="text-[11px] text-muted-foreground">Read-only · live file unchanged</span>
          </div>
        </div>
        <TabsContent value="unified" className="min-h-0 flex-1 overflow-auto px-4 py-4">
          {isLoading ? <DiffSkeleton /> : <UnifiedDiff parts={diff} />}
        </TabsContent>
        <TabsContent value="split" className="min-h-0 flex-1 overflow-auto px-4 py-4">
          {isLoading ? <DiffSkeleton /> : <SplitDiff original={original} proposed={proposed} />}
        </TabsContent>
      </Tabs>
      <Separator />
      {!readOnly && !historical && (
        <footer className="flex flex-wrap items-center justify-between gap-2 bg-muted/30 px-4 py-3">
          <p className="text-xs text-muted-foreground" role="status">
            {conflicts > 0 ? 'Resolve overlapping edits before accepting.' : stale ? 'Confirm the reviewed merge to update the live document.' : 'Review the draft, then accept or reject it.'}
          </p>
          <div className="flex items-center gap-2">
            {onReject && <Button variant="outline" onClick={() => setConfirmAction('reject')}>Reject draft</Button>}
            {stale && onConfirmStale ? (
              <Button onClick={() => setConfirmAction('stale')} disabled={isLoading || conflicts > 0}><Check className="mr-1 size-4" /> Confirm merge</Button>
            ) : (
              onAccept && <Button onClick={() => setConfirmAction('accept')} disabled={isLoading || conflicts > 0 || invalidDraft}><Check className="mr-1 size-4" /> Accept draft</Button>
            )}
          </div>
        </footer>
      )}
      <AlertDialog open={confirmAction !== null} onOpenChange={(isOpen) => { if (!isOpen) setConfirmAction(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmAction === 'reject' ? 'Discard this draft?' : confirmAction === 'stale' ? 'Confirm merged draft?' : 'Accept this draft?'}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmAction === 'reject'
                ? 'The loop draft will be removed. Your original document will remain unchanged.'
                : confirmAction === 'stale'
                  ? 'This merge preview includes changes made to the live document after the loop began. Confirm only if this is the version you reviewed.'
                  : 'The accepted draft will be merged into the live document. Your latest non-overlapping edits are preserved.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setConfirmAction(null)}>Keep reviewing</AlertDialogCancel>
            <AlertDialogAction
              variant={confirmAction === 'reject' ? 'destructive' : 'default'}
              onClick={() => {
                const action = confirmAction
                setConfirmAction(null)
                if (action === 'reject') void onReject?.()
                if (action === 'accept') void onAccept?.()
                if (action === 'stale') void onConfirmStale?.()
              }}
            >
              {confirmAction === 'reject' ? 'Discard draft' : 'Confirm and write'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

function UnifiedDiff({ parts }: { parts: ParagraphDiffPart[] }) {
  return (
    <pre className="whitespace-pre-wrap break-words font-mono text-[13px] leading-6 text-foreground">
      {parts.map((part, index) => {
        if (part.kind === 'added') return <ins key={index} className="rounded-sm bg-emerald-500/15 text-emerald-800 no-underline decoration-emerald-700 dark:text-emerald-200">{part.value}</ins>
        if (part.kind === 'removed') return <del key={index} className="rounded-sm bg-rose-500/15 text-rose-800 line-through decoration-rose-700 dark:text-rose-200">{part.value}</del>
        return <span key={index}>{part.value}</span>
      })}
    </pre>
  )
}

function SplitDiff({ original, proposed }: { original: string; proposed: string }) {
  const left = original.split('\n')
  const right = proposed.split('\n')
  const rows = Math.max(left.length, right.length)
  return (
    <div className="grid grid-cols-2 divide-x divide-border overflow-x-auto rounded-md border border-border text-xs">
      <div><div className="sticky top-0 bg-muted px-3 py-2 font-medium">Current document</div>{Array.from({ length: rows }, (_, i) => <pre key={`old-${i}`} className="min-h-6 whitespace-pre-wrap px-3 py-1 font-mono text-muted-foreground">{left[i] ?? ' '}</pre>)}</div>
      <div><div className="sticky top-0 bg-muted px-3 py-2 font-medium">Loop draft</div>{Array.from({ length: rows }, (_, i) => <pre key={`new-${i}`} className="min-h-6 whitespace-pre-wrap px-3 py-1 font-mono text-foreground">{right[i] ?? ' '}</pre>)}</div>
    </div>
  )
}

function DiffSkeleton() {
  return <div aria-label="Loading diff" aria-busy="true" className="space-y-3"><div className="h-4 w-3/4 animate-pulse rounded bg-muted" /><div className="h-4 w-full animate-pulse rounded bg-muted" /><div className="h-4 w-5/6 animate-pulse rounded bg-muted" /></div>
}

