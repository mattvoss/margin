import { Users } from 'lucide-react'
import { useCharactersStore } from '../stores/charactersStore'
import { InputGroupButton } from '@/components/ui/input-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export function CurrentStateButton({ className = '' }: { className?: string }) {
  const setDialogOpen = useCharactersStore((state) => state.setDialogOpen)
  const tracking = useCharactersStore((state) => state.tracking)
  const error = useCharactersStore((state) => state.error)
  const activeCharacterCount = useCharactersStore(
    (state) => (state.state?.characters ?? []).filter((character) => character.active).length,
  )

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <InputGroupButton
            type="button"
            variant="ghost"
            size="icon-sm"
            className={`relative ${className}`}
            onClick={() => setDialogOpen(true)}
            aria-label="Open current state"
          >
            <Users className={`size-4 ${tracking ? 'animate-pulse' : ''}`} />
            {activeCharacterCount > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[13px] h-[13px] px-[3px] rounded-full bg-[var(--accent-brown)] text-[var(--text-inverse)] text-[8px] leading-[13px] text-center font-medium tabular-nums">
                {activeCharacterCount}
              </span>
            )}
            {error && (
              <span className="absolute -bottom-0.5 -left-0.5 h-1.5 w-1.5 rounded-full bg-red-500" />
            )}
          </InputGroupButton>
        }
      />
      <TooltipContent
        side="top"
        align="end"
        className="max-w-[280px] whitespace-normal bg-[var(--bg-elevated)] border-[var(--border)] text-[10.5px]"
      >
        {tracking
          ? 'Updating story state…'
          : error
            ? `Character tracker: ${error}`
            : activeCharacterCount > 0
              ? `${activeCharacterCount} active character${activeCharacterCount === 1 ? '' : 's'} — view current state`
              : 'Current State'}
      </TooltipContent>
    </Tooltip>
  )
}
