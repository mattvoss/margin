import * as React from 'react'
import { Dialog as DialogPrimitive } from '@base-ui/react/dialog'
import { XIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'

function Sheet(props: DialogPrimitive.Root.Props) {
  return <DialogPrimitive.Root data-slot="sheet" {...props} />
}

function SheetTrigger(props: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="sheet-trigger" {...props} />
}

function SheetContent({
  side = 'right',
  className,
  children,
  showCloseButton = true,
  ...props
}: DialogPrimitive.Popup.Props & {
  side?: 'left' | 'right' | 'top' | 'bottom'
  showCloseButton?: boolean
}) {
  const position = {
    left: 'inset-y-0 left-0 h-full w-[min(42rem,95vw)] border-r data-open:slide-in-from-left data-closed:slide-out-to-left',
    right: 'inset-y-0 right-0 h-full w-[min(42rem,95vw)] border-l data-open:slide-in-from-right data-closed:slide-out-to-right',
    top: 'inset-x-0 top-0 max-h-[85vh] border-b data-open:slide-in-from-top data-closed:slide-out-to-top',
    bottom: 'inset-x-0 bottom-0 max-h-[85vh] border-t data-open:slide-in-from-bottom data-closed:slide-out-to-bottom',
  }[side]

  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[1px] data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
      <DialogPrimitive.Popup
        data-slot="sheet-content"
        className={cn('fixed z-50 flex flex-col gap-4 bg-background text-foreground shadow-xl outline-none duration-200 data-open:animate-in data-closed:animate-out', position, className)}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            aria-label="Close panel"
            render={<Button variant="ghost" size="icon-sm" className="absolute right-3 top-3" />}
          >
            <XIcon aria-hidden="true" />
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Popup>
    </DialogPrimitive.Portal>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div className={cn('flex flex-col gap-1.5 px-5 pt-5', className)} {...props} />
}

function SheetTitle(props: DialogPrimitive.Title.Props) {
  return <DialogPrimitive.Title className="text-base font-semibold" {...props} />
}

function SheetDescription(props: DialogPrimitive.Description.Props) {
  return <DialogPrimitive.Description className="text-sm text-muted-foreground" {...props} />
}

export { Sheet, SheetTrigger, SheetContent, SheetHeader, SheetTitle, SheetDescription }
