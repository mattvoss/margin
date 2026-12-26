import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, ChevronDown, ChevronRight, RefreshCw, Search, FileText, Trash2 } from 'lucide-react'
import { API_BASE, apiFetch } from '../../lib/api'
import { useSettingsStore } from '../../stores/settingsStore'
import { useEditorStore } from '../../stores/editorStore'
import { useCharactersStore } from '../../stores/charactersStore'
import { confirmDialog } from '../../stores/dialogStore'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { memorySearchState, memorySearchStatusMessage, type MemorySearchState } from './workspaceMemorySearch'
import { AgentQuestionnaire, type AgentQuestion } from '@/components/AgentQuestionnaire'

type RagDocument = {
  filePath: string
  docType: 'chapter' | 'character' | 'world' | 'document'
  entityName: string
  chapterNum: number | null
  povCharacter: string | null
  contentHash: string
  chunkCount: number
  updatedAt: string
}

type RagChunk = {
  chunkId: string
  filePath: string
  docType: RagDocument['docType']
  chunkType: 'prose' | 'scene_summary' | 'lore' | 'character_sheet' | 'document'
  entityName: string
  chapterNum: number | null
  sceneNum: number | null
  sceneId: string | null
  povCharacter: string | null
  charactersPresent: string[]
  location: string | null
  timelineMarker: string | null
  sectionHeader: string | null
  text: string
}

type SyncResult = {
  filesDiscovered: number
  filesAdded: number
  filesUpdated: number
  filesUnchanged: number
  filesDeleted: number
  chunksIndexed: number
  failures: Array<{ path: string; reason: string }>
}

type IndexResponse = { documents: RagDocument[]; filesDiscovered: number; status: { documentCount: number; chunkCount: number; lastSyncAt: string | null } }

type SectionId = 'memories' | 'index' | 'sync'
type SearchProfile = 'general' | 'continuity' | 'drafting' | 'lore'
type RagSearchResult = {
  filePath: string
  docType: string
  chunkType: RagChunk['chunkType']
  entityName: string
  chapterNum: number | null
  sceneNum: number | null
  sceneId: string | null
  sectionHeader: string | null
  text: string
  score: number
  relevance?: {
    chapterDistance: number | null
    historicalIntent: boolean
    futureRelative: boolean
  }
  temporalDistance?: number | null
  isAnchorChapter?: boolean
}

export function WorkspaceIndexDialog({ onClose }: { onClose: () => void }) {
  const workspaceKey = useSettingsStore(state => state.selectedWorkspaceDir() ?? 'sample')
  const workspaceName = useSettingsStore(state => {
    const dir = state.selectedWorkspaceDir()
    return dir ? dir.split(/[\\/]/).filter(Boolean).at(-1) ?? dir : 'sample-workspace'
  })
  const [activeSection, setActiveSection] = useState<SectionId>('memories')
  const [documents, setDocuments] = useState<RagDocument[]>([])
  const [status, setStatus] = useState<IndexResponse['status']>({ documentCount: 0, chunkCount: 0, lastSyncAt: null })
  const [filesDiscovered, setFilesDiscovered] = useState(0)
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [syncResult, setSyncResult] = useState<SyncResult | null>(null)
  const [filter, setFilter] = useState('')
  const [typeFilter, setTypeFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [searchProfile, setSearchProfile] = useState<SearchProfile>('general')
  const [searchResults, setSearchResults] = useState<RagSearchResult[]>([])
  const [clarificationId, setClarificationId] = useState<string | null>(null)
  const [clarificationWorkspaceKey, setClarificationWorkspaceKey] = useState<string | null>(null)
  const [clarificationQuestions, setClarificationQuestions] = useState<AgentQuestion[]>([])
  const [clarificationAnswers, setClarificationAnswers] = useState<Record<string, string>>({})
  const [evidenceNotice, setEvidenceNotice] = useState<string | null>(null)
  const searchRequestRef = useRef(0)
  const previousWorkspaceKeyRef = useRef(workspaceKey)
  const [searchedQuery, setSearchedQuery] = useState('')
  const [searchedProfile, setSearchedProfile] = useState<SearchProfile>('general')
  const [plannedQueries, setPlannedQueries] = useState<string[]>([])
  const [plannerFallback, setPlannerFallback] = useState(false)
  const [searchState, setSearchState] = useState<MemorySearchState>('idle')
  const [searching, setSearching] = useState(false)
  const [searchOffset, setSearchOffset] = useState<number | null>(null)
  const [expandedChunkKey, setExpandedChunkKey] = useState<string | null>(null)
  const [chunksByFile, setChunksByFile] = useState<Record<string, RagChunk[]>>({})
  const [chunksLoading, setChunksLoading] = useState<string | null>(null)
  const [deletingFile, setDeletingFile] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const response = await apiFetch(`${API_BASE}/api/rag/index`)
      if (!response.ok) throw new Error('Could not load the workspace index.')
      const result = await response.json() as IndexResponse
      if (useSettingsStore.getState().selectedWorkspaceDir() !== (workspaceKey === 'sample' ? null : workspaceKey)) return
      setDocuments(result.documents)
      setStatus(result.status)
      setFilesDiscovered(result.filesDiscovered)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the workspace index.')
    } finally {
      setLoading(false)
    }
  }, [workspaceKey])

  useEffect(() => {
    const timer = window.setTimeout(() => { void load() }, 0)
    return () => window.clearTimeout(timer)
  }, [load])
  const visibleExpandedFile = expandedChunkKey?.startsWith(`${workspaceKey}:`)
    ? expandedChunkKey.slice(workspaceKey.length + 1)
    : null

  const toggleIndexedChunks = async (filePath: string) => {
    const fileKey = `${workspaceKey}:${filePath}`
    if (visibleExpandedFile === filePath) {
      setExpandedChunkKey(null)
      return
    }
    setExpandedChunkKey(fileKey)
    setError(null)
    if (chunksByFile[fileKey]) return
    setChunksLoading(filePath)
    try {
      const response = await apiFetch(`${API_BASE}/api/rag/index?file=${encodeURIComponent(filePath)}`)
      if (!response.ok) throw new Error('Could not load indexed chunks for this file.')
      const body = await response.json() as { chunks?: RagChunk[] }
      if ((useSettingsStore.getState().selectedWorkspaceDir() ?? 'sample') !== workspaceKey) return
      setChunksByFile(prev => ({
        ...prev,
        [fileKey]: Array.isArray(body.chunks) ? body.chunks : [],
      }))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load indexed chunks for this file.')
    } finally {
      setChunksLoading(current => current === filePath ? null : current)
    }
  }

  const deleteIndexedFile = async (doc: RagDocument) => {
    const filePath = doc.filePath
    const confirmed = await confirmDialog({
      title: `Delete index for "${filePath}"?`,
      description: 'The source file stays in your workspace. Its indexed content is removed until the file is synced again.',
      confirmLabel: 'Delete index',
      destructive: true,
    })
    if (!confirmed) return
    setDeletingFile(filePath)
    setError(null)
    try {
      const response = await apiFetch(`${API_BASE}/api/rag/index?file=${encodeURIComponent(filePath)}`, { method: 'DELETE' })
      const body = await response.json().catch(() => null) as { detail?: string } | null
      if (!response.ok) throw new Error(body?.detail || 'Could not delete the file index.')
      if ((useSettingsStore.getState().selectedWorkspaceDir() ?? 'sample') !== workspaceKey) return
      setDocuments(prev => prev.filter(item => item.filePath !== filePath))
      setStatus(prev => ({
        ...prev,
        documentCount: Math.max(0, prev.documentCount - 1),
        chunkCount: Math.max(0, prev.chunkCount - doc.chunkCount),
      }))
      setChunksByFile(prev => {
        const next = { ...prev }
        delete next[`${workspaceKey}:${filePath}`]
        return next
      })
      setExpandedChunkKey(previous => previous === `${workspaceKey}:${filePath}` ? null : previous)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete the file index.')
    } finally {
      setDeletingFile(current => current === filePath ? null : current)
    }
  }

  const sync = async () => {
    setSyncing(true)
    setError(null)
    setSyncResult(null)
    try {
      const response = await apiFetch(`${API_BASE}/api/rag/index`, { method: 'POST' })
      const body = await response.json().catch(() => null) as SyncResult | { detail?: string } | null
      if (!response.ok) throw new Error(body && 'detail' in body && body.detail ? body.detail : 'Workspace sync failed.')
      if (useSettingsStore.getState().selectedWorkspaceDir() !== (workspaceKey === 'sample' ? null : workspaceKey)) return
      setSyncResult(body as SyncResult)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Workspace sync failed.')
    } finally {
      setSyncing(false)
    }
  }

  const clearClarification = () => {
    setClarificationId(null)
    setClarificationWorkspaceKey(null)
    setClarificationQuestions([])
    setClarificationAnswers({})
  }

  useEffect(() => {
    if (previousWorkspaceKeyRef.current === workspaceKey) return
    previousWorkspaceKeyRef.current = workspaceKey
    searchRequestRef.current += 1
    setSearching(false)
    setSearchResults([])
    setSearchState('idle')
    setSearchOffset(null)
    setPlannerFallback(false)
    setPlannedQueries([])
    setEvidenceNotice(null)
    setClarificationId(null)
    setClarificationWorkspaceKey(null)
    setClarificationQuestions([])
    setClarificationAnswers({})
    setSearchedQuery('')
    setError(null)
  }, [workspaceKey])

  const search = async (offset = 0, continuationQuery = query, continuationProfile = searchProfile) => {
    setError(null)
    const requestedQuery = continuationQuery || query
    const canResumeClarification = offset === 0
      && clarificationId != null
      && clarificationWorkspaceKey === workspaceKey
      && requestedQuery === searchedQuery
      && continuationProfile === searchedProfile
    const resumeClarificationId = canResumeClarification ? clarificationId : null
    const clarificationAnswersToSubmit = resumeClarificationId ? clarificationAnswers : {}
    const requestId = searchRequestRef.current + 1
    searchRequestRef.current = requestId

    if (offset === 0 && !resumeClarificationId) {
      setSearchResults([])
      setSearchState('idle')
      setSearchOffset(null)
      setPlannerFallback(false)
      setPlannedQueries([])
      setEvidenceNotice(null)
      clearClarification()
      setSearchedQuery(query)
      setSearchedProfile(searchProfile)
    }
    setSearching(true)
    setActiveSection('memories')
    try {
      const state = useEditorStore.getState()
      const response = await apiFetch(`${API_BASE}/api/rag/search`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          query: requestedQuery,
          currentChapterPath: state.currentFilePath,
          last_focused_chapter_path: useCharactersStore.getState().lastFocusedChapterPath(useSettingsStore.getState().selectedWorkspaceDir()),
          profile: continuationProfile,
          offset,
          limit: 20,
          ...(offset > 0 && plannedQueries.length ? { plannedQueries } : {}),
          ...(resumeClarificationId ? { clarification_id: resumeClarificationId, clarification_answers: clarificationAnswersToSubmit } : {}),
        }),
      })
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { detail?: string } | null
        throw new Error(body?.detail || 'Index search failed.')
      }
      const result = await response.json() as {
        available?: boolean
        status?: 'needs_clarification' | 'complete'
        clarification_id?: string
        questions?: AgentQuestion[]
        results?: typeof searchResults
        nextOffset?: number | null
        plannerFallback?: boolean
        plannedQueries?: string[]
        evidenceNotice?: string
      }
      const isCurrentRequest = searchRequestRef.current === requestId
        && useSettingsStore.getState().selectedWorkspaceDir() === (workspaceKey === 'sample' ? null : workspaceKey)
      if (!isCurrentRequest) {
        return
      }

      if (result.status === 'needs_clarification' && result.clarification_id && result.questions?.length) {
        setClarificationId(result.clarification_id)
        setClarificationWorkspaceKey(workspaceKey)
        setClarificationQuestions(result.questions)
        setClarificationAnswers({})
        setSearchResults([])
        setSearchOffset(null)
        setEvidenceNotice(null)
        return
      }

      const nextSearchState = memorySearchState(result.available)
      setSearchState(nextSearchState)
      setEvidenceNotice(result.evidenceNotice ?? null)

      if (nextSearchState === 'unavailable') {
        clearClarification()
        setSearchResults([])
        setSearchOffset(null)
        return
      }

      setSearchResults(previous => offset === 0 ? result.results ?? [] : [...previous, ...(result.results ?? [])])
      setSearchOffset(result.nextOffset ?? null)
      setPlannerFallback(result.plannerFallback === true)
      setPlannedQueries(result.plannedQueries ?? [])
      clearClarification()
    } catch (err) {
      if (searchRequestRef.current !== requestId) return
      setError(err instanceof Error ? err.message : 'Index search failed.')
    } finally {
      if (searchRequestRef.current === requestId) setSearching(false)
    }
  }

  const visible = useMemo(() => documents.filter(doc =>
    (typeFilter === 'all' || doc.docType === typeFilter)
    && (!filter.trim() || `${doc.filePath} ${doc.entityName} ${doc.docType}`.toLowerCase().includes(filter.trim().toLowerCase())),
  ), [documents, filter, typeFilter])

  const counts = useMemo(() => documents.reduce<Record<string, number>>((acc, doc) => {
    acc[doc.docType] = (acc[doc.docType] ?? 0) + 1
    return acc
  }, {}), [documents])

  const sections: Array<{ id: SectionId; label: string; detail: string }> = [
    { id: 'memories', label: 'Memories', detail: 'Search retrieved workspace knowledge.' },
    { id: 'index', label: 'Index', detail: 'Inspect what was indexed for each file and delete file indexes.' },
    { id: 'sync', label: 'Sync', detail: 'Incrementally sync workspace files.' },
  ]

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent showCloseButton={false} className="max-w-4xl! w-full p-0 gap-0 bg-[var(--bg)] border-[var(--border-subtle)] rounded-[16px] h-[720px] max-h-[90vh] overflow-hidden font-sans sm:max-w-4xl">
        <DialogTitle className="sr-only">Workspace settings: {workspaceName}</DialogTitle>
        <div className="flex flex-1 overflow-hidden h-full max-h-[90vh]">
          <nav aria-label="Workspace settings sections" className="w-[190px] border-r border-[var(--border-subtle)] p-3 flex flex-col gap-1 shrink-0">
            <p className="px-3 py-2 text-[11px] text-[var(--text-muted)] truncate" title={workspaceName}>{workspaceName}</p>
            {sections.map(section => <Button key={section.id} variant="ghost" onClick={() => setActiveSection(section.id)} className={`justify-start px-3 py-2 text-[13px] rounded-[8px] ${activeSection === section.id ? 'bg-[var(--bg-hover)] text-[var(--text-heading)] font-medium' : 'text-[var(--text-secondary)]'}`}>{section.label}</Button>)}
          </nav>
          <div className="flex-1 min-w-0 relative flex flex-col">
            <Button variant="ghost" size="icon-sm" onClick={onClose} className="absolute top-4 right-5 z-10" aria-label="Close workspace settings">×</Button>
            <ScrollArea className="flex-1 h-full">
              <div className="px-6 py-8 pr-12">
                <h2 className="text-[20px] font-medium text-[var(--text-heading)] mb-1">{sections.find(item => item.id === activeSection)?.label}</h2>
                <p className="text-[12px] text-[var(--text-secondary)] mb-5">{sections.find(item => item.id === activeSection)?.detail}</p>
                {activeSection === 'memories' && <section className="flex flex-col gap-4">
                  <p className="text-[12px] text-[var(--text-secondary)]">Retrieved file excerpts are untrusted reference material. The workspace files remain the source of truth.</p>
                  <p className="text-[12px] text-[var(--text-secondary)]">Your query, chapter metadata, questionnaire answers, and bounded retrieved excerpts are sent to the active chat endpoint so it can plan searches and check evidence. Search inputs are also sent to the configured embedding endpoint. Whole chapter files and editor history are not sent.</p>
                  <div className="flex gap-2">
                    <input aria-label="Search indexed workspace by question or sentence" value={query} onChange={event => {
                      setQuery(event.target.value)
                      clearClarification()
                      setPlannedQueries([])
                      setSearchOffset(null)
                      setEvidenceNotice(null)
                    }} onKeyDown={event => { if (event.key === 'Enter') void search() }} placeholder="Ask a question or describe what to find" disabled={searching} className="flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-[12px]" />
                    <select aria-label="Retrieval profile" value={searchProfile} onChange={event => {
                      setSearchProfile(event.target.value as typeof searchProfile)
                      clearClarification()
                      setPlannedQueries([])
                      setSearchOffset(null)
                      setEvidenceNotice(null)
                    }} disabled={searching} className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 text-[12px]">
                      <option value="general">General</option>
                      <option value="continuity">Continuity</option>
                      <option value="drafting">Drafting</option>
                      <option value="lore">Lore</option>
                    </select>
                    <Button onClick={() => void search()} disabled={searching}><Search size={14} />{searching ? 'Searching…' : 'Search'}</Button>
                  </div>
                  {searchResults.map((result, index) => <article key={`${result.sceneId ?? result.filePath}-${index}`} className="rounded-lg border border-[var(--border-subtle)] p-3">
                    <p className="text-[11px] text-[var(--text-muted)]">{result.chunkType} · {result.entityName}{result.chapterNum ? ` · Chapter ${result.chapterNum}` : ''}{result.sceneNum ? ` · Scene ${result.sceneNum}` : ''}{result.sectionHeader ? ` · ${result.sectionHeader}` : ''} · relevance {result.score.toFixed(2)}{result.isAnchorChapter ? ' · current anchor chapter' : result.temporalDistance != null ? ` · ${result.temporalDistance} chapter${result.temporalDistance === 1 ? '' : 's'} earlier` : ''}{result.relevance?.futureRelative ? ' · future-relative' : ''} · {result.filePath}</p>
                    <p className="mt-2 text-[12px] whitespace-pre-wrap break-words">{result.text}</p>
                  </article>)}
                  {searchOffset != null && <Button onClick={() => void search(searchOffset, searchedQuery, searchedProfile)} disabled={searching || query !== searchedQuery || searchProfile !== searchedProfile}>Load more relevant results</Button>}
                  {searching && <p role="status" className="text-[12px] text-[var(--text-muted)]">Searching workspace…</p>}
                  {!searching && plannerFallback && <p role="status" className="text-[12px] text-[var(--text-muted)]">Query planning was unavailable; showing results for your original query.</p>}
                  {clarificationQuestions.length > 0 && <div className="rounded-lg border border-[var(--border-subtle)] p-3">
                    <p className="mb-3 text-[12px] text-[var(--text-secondary)]">I need a little more context before searching. Your current search and workspace will be kept while you answer.</p>
                    <AgentQuestionnaire
                      key={`${clarificationId ?? 'memory-search-questionnaire'}:${clarificationQuestions.map(question => question.id).join(',')}`}
                      questions={clarificationQuestions}
                      answers={clarificationAnswers}
                      open
                      disabled={searching}
                      mode="planner"
                      title="Clarify this search"
                      triggerLabel="Search questions"
                      submitLabel="Continue search"
                      onOpenChange={open => { if (!open) clearClarification() }}
                      onAnswer={(id, answer) => setClarificationAnswers(previous => ({ ...previous, [id]: answer }))}
                      onSubmit={() => void search(0, searchedQuery, searchedProfile)}
                      onCancel={clearClarification}
                    />
                  </div>}
                  {!searching && evidenceNotice && <p role="status" className="text-[12px] text-[var(--text-muted)]">{evidenceNotice}</p>}
                  {!searching && !evidenceNotice && !searchResults.length && <p role="status" className="text-[12px] text-[var(--text-muted)]">{memorySearchStatusMessage(searchState, searchResults.length, documents.length)}</p>}
                </section>}
        {activeSection === 'index' && <section className="flex flex-col gap-4">
                  <div className="rounded-lg border border-[var(--border-subtle)] p-4">
                    <div className="flex items-center gap-2"><FileText size={16} /><strong className="text-[13px]">{status.documentCount} indexed documents</strong><span className="text-[12px] text-[var(--text-muted)]">· {status.chunkCount} chunks</span></div>
                    <p className="mt-1 text-[11px] text-[var(--text-muted)]">{filesDiscovered} eligible Markdown/text files in this workspace</p>
                    {status.lastSyncAt && <p className="mt-2 text-[11px] text-[var(--text-muted)]">Last changed: {new Date(status.lastSyncAt).toLocaleString()}</p>}
                    <div className="mt-3 flex flex-wrap gap-2">{['chapter', 'character', 'world', 'document'].map(type => <span key={type} className="rounded-full bg-[var(--bg-hover)] px-2 py-1 text-[11px]">{type}: {counts[type] ?? 0}</span>)}</div>
                  </div>
                  <div className="flex gap-2">
                    <input aria-label="Filter indexed documents" value={filter} onChange={event => setFilter(event.target.value)} placeholder="Filter documents" className="flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-[12px]" />
                    <select aria-label="Filter by document type" value={typeFilter} onChange={event => setTypeFilter(event.target.value)} className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 text-[12px]">
                      <option value="all">All types</option><option value="chapter">Chapter</option><option value="character">Character</option><option value="world">World</option><option value="document">Document</option>
                    </select>
                  </div>
                  {loading ? <p role="status" className="text-[12px]">Loading index…</p> : visible.map(doc => {
                    const isExpanded = visibleExpandedFile === doc.filePath
                    const chunks = chunksByFile[`${workspaceKey}:${doc.filePath}`]
                    const isLoadingChunks = chunksLoading === doc.filePath
                    const isDeleting = deletingFile === doc.filePath
                    return (
                      <article key={doc.filePath} className="rounded-lg border border-[var(--border-subtle)]">
                        <div className="flex items-start justify-between gap-3 p-3">
                          <button
                            type="button"
                            onClick={() => void toggleIndexedChunks(doc.filePath)}
                            aria-expanded={isExpanded}
                            title={isExpanded ? 'Hide indexed content' : 'Show indexed content'}
                            className="flex-1 min-w-0 text-left"
                          >
                            <div className="flex items-center gap-1.5">
                              {isExpanded ? <ChevronDown size={14} className="shrink-0 text-[var(--text-muted)]" /> : <ChevronRight size={14} className="shrink-0 text-[var(--text-muted)]" />}
                              <span className="text-[12px] font-medium break-all">{doc.filePath}</span>
                            </div>
                            <p className="mt-1 pl-[20px] text-[11px] text-[var(--text-muted)]">{doc.docType} · {doc.entityName}{doc.chapterNum ? ` · Chapter ${doc.chapterNum}` : ''}{doc.povCharacter ? ` · POV ${doc.povCharacter}` : ''}</p>
                          </button>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="text-[11px] text-[var(--text-muted)]">{doc.chunkCount} chunks</span>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              onClick={() => void deleteIndexedFile(doc)}
                              disabled={isDeleting}
                              title={`Delete index for ${doc.filePath}`}
                              aria-label={`Delete index for ${doc.filePath}`}
                            >
                              {isDeleting ? <RefreshCw size={13} className="animate-spin" /> : <Trash2 size={13} />}
                            </Button>
                          </div>
                        </div>
                        {isExpanded && (
                          <div className="border-t border-[var(--border-subtle)] p-3 flex flex-col gap-3">
                            {isLoadingChunks ? (
                              <p role="status" className="text-[12px] text-[var(--text-muted)]">Loading indexed content…</p>
                            ) : chunks && chunks.length > 0 ? chunks.map(chunk => (
                              <div key={chunk.chunkId} className="rounded-md bg-[var(--bg-hover)]/60 p-2.5">
                            <p className="text-[11px] text-[var(--text-muted)]">{chunk.chunkId} · {chunk.chunkType} · {chunk.entityName}{chunk.chapterNum ? ` · Chapter ${chunk.chapterNum}` : ''}{chunk.sceneNum ? ` · Scene ${chunk.sceneNum}` : ''}{chunk.povCharacter ? ` · POV ${chunk.povCharacter}` : ''}{chunk.location ? ` · ${chunk.location}` : ''}{chunk.sectionHeader ? ` · ${chunk.sectionHeader}` : ''}</p>
                                <p className="mt-1.5 text-[12px] whitespace-pre-wrap break-words">{chunk.text}</p>
                              </div>
                            )) : (
                              <p className="text-[12px] text-[var(--text-muted)]">No indexed content was found for this file.</p>
                            )}
                          </div>
                        )}
                      </article>
                    )
                  })}
                  {!loading && !visible.length && <p role="status" className="text-[12px] text-[var(--text-muted)]">No documents match this filter.</p>}
                </section>}
                {activeSection === 'sync' && <section className="flex flex-col gap-4">
                  <div className="rounded-lg border border-[var(--border-subtle)] p-4">
                    <div className="flex items-start gap-2"><CheckCircle2 size={17} className="mt-0.5 text-[var(--accent-brown)]" /><div><p className="text-[13px] font-medium">Incremental workspace sync</p><p className="mt-1 text-[12px] text-[var(--text-secondary)]">All eligible Markdown and text files are scanned. Unchanged files are skipped; changed files are re-embedded, and deleted files are pruned.</p></div></div>
                    <Button onClick={() => void sync()} disabled={syncing} className="mt-4"><RefreshCw size={14} className={syncing ? 'animate-spin' : ''} />{syncing ? 'Syncing…' : 'Sync workspace'}</Button>
                    <p className="mt-3 text-[11px] text-[var(--text-muted)]">Indexing sends file text to the embedding model configured under global Settings → Endpoints. The RAG database is derived and can be rebuilt from source files.</p>
                  </div>
                  {syncResult && <div role="status" className="rounded-lg border border-[var(--border-subtle)] p-4 text-[12px]">Discovered {syncResult.filesDiscovered}; added {syncResult.filesAdded}; updated {syncResult.filesUpdated}; unchanged {syncResult.filesUnchanged}; deleted {syncResult.filesDeleted}; indexed {syncResult.chunksIndexed} chunks.{syncResult.failures.length > 0 && <ul className="mt-2 list-disc pl-5 text-amber-700">{syncResult.failures.map(failure => <li key={`${failure.path}-${failure.reason}`}>{failure.path}: {failure.reason}</li>)}</ul>}</div>}
                  {error && <p role="alert" className="text-[12px] text-red-600">{error}</p>}
                  <button onClick={() => void load()} className="self-start inline-flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)]"><RefreshCw size={13} /> Refresh index status</button>
                </section>}
                {error && activeSection !== 'sync' && <p role="alert" className="mt-3 text-[12px] text-red-600">{error}</p>}
              </div>
            </ScrollArea>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
