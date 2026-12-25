export type MemorySearchState = 'idle' | 'complete' | 'unavailable'

export function memorySearchState(available: boolean | undefined): MemorySearchState {
  return available === true ? 'complete' : 'unavailable'
}

export function memorySearchStatusMessage(
  state: MemorySearchState,
  resultCount: number,
  indexedFileCount: number,
): string {
  if (state === 'unavailable') {
    return 'Workspace search is unavailable. Check MARGIN_RAG_ENABLED and configure an embedding model in Settings → Endpoints.'
  }

  if (state === 'complete') {
    return resultCount ? '' : 'No relevant excerpts found. Try a different query or retrieval profile.'
  }

  return indexedFileCount
    ? 'Search the index to see relevant workspace excerpts.'
    : 'No indexed files yet. Run Sync to build the workspace index.'
}
