import { describe, expect, it } from 'vitest'
import { memorySearchState, memorySearchStatusMessage } from './workspaceMemorySearch'

describe('workspace memory search status', () => {
  it('marks disabled and failed searches as unavailable', () => {
    expect(memorySearchState(false)).toBe('unavailable')
    expect(memorySearchState(undefined)).toBe('unavailable')
    expect(memorySearchState(true)).toBe('complete')
  })

  it('explains when search is unavailable', () => {
    expect(memorySearchStatusMessage('unavailable', 0, 1))
      .toContain('configure an embedding model')
  })

  it('distinguishes a completed search with no matches from an unsearched index', () => {
    expect(memorySearchStatusMessage('complete', 0, 1)).toContain('No relevant excerpts found')
    expect(memorySearchStatusMessage('idle', 0, 1)).toContain('Search the index')
  })

  it('prompts to sync when the workspace has no indexed files', () => {
    expect(memorySearchStatusMessage('idle', 0, 0)).toContain('Run Sync')
  })
})
