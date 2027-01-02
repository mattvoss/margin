import { Toolbar as ToolbarPrimitive } from '@base-ui/react/toolbar'
import { cn } from '@/lib/utils'

function Toolbar(props: ToolbarPrimitive.Root.Props) {
  return <ToolbarPrimitive.Root data-slot="toolbar" {...props} className={cn('flex items-center gap-1 rounded-md border border-border bg-background p-1', props.className)} />
}

function ToolbarGroup(props: ToolbarPrimitive.Group.Props) {
  return <ToolbarPrimitive.Group data-slot="toolbar-group" {...props} className={cn('flex items-center gap-1', props.className)} />
}

function ToolbarButton(props: ToolbarPrimitive.Button.Props) {
  return <ToolbarPrimitive.Button data-slot="toolbar-button" {...props} className={cn('relative inline-flex min-h-8 items-center justify-center gap-1.5 rounded px-2 text-sm text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50', props.className)} />
}

function ToolbarSeparator(props: ToolbarPrimitive.Separator.Props) {
  return <ToolbarPrimitive.Separator data-slot="toolbar-separator" {...props} className={cn('mx-1 h-5 w-px bg-border', props.className)} />
}

export { Toolbar, ToolbarGroup, ToolbarButton, ToolbarSeparator }
