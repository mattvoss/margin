import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loopTools, loopToolsWithRag, draftPathFor, resolveWorkPath } from './tools.server'

let dir: string
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'margin-tools-'))
  await mkdir(join(dir, 'chapters'), { recursive: true })
  await writeFile(join(dir, 'chapters', 'ch01.md'), '# The Crown\n\nA paragraph with a <!-- comment --> note and a [link](../kb/x.md).\n')
})
afterAll(async () => { await rm(dir, { recursive: true, force: true }) })

const deps = () => ({
  workspaceDir: dir,
  loopId: 'abc',
  sourceRelPath: 'chapters/ch01.md',
  artifactType: 'chapter' as const,
  draftText: '',
  snapshotText: '',
})

describe('loopTools', () => {
  it('read_clean strips comments and unlinks relative links in prose mode', async () => {
    const tools = loopTools(deps())
    const result = await tools.read_clean.execute?.({ path: 'chapters/ch01.md', mode: 'prose' }, {} as never)
    expect(result.text).not.toContain('comment')
    expect(result.text).not.toContain('(../kb/x.md)')
    expect(result.text).toContain('link')
  })

  it('read_workspace_file handles missing files and suggestions', async () => {
    const tools = loopTools(deps())
    const res = await tools.read_workspace_file.execute?.({ path: 'chapters/ch01' }, {} as never)
    expect(res?.error).toContain('File not found')
    expect(res?.suggestions).toContain('chapters/ch01.md')
  })

  it('read_workspace_file handles directories', async () => {
    const tools = loopTools(deps())
    const res = await tools.read_workspace_file.execute?.({ path: 'chapters' }, {} as never)
    expect(res?.error).toContain('Path is a directory')
  })

  it('read_workspace_file rejects .work/', async () => {
    const tools = loopTools(deps())
    await expect(tools.read_workspace_file.execute?.({ path: '.work/some-file' }, {} as never)).rejects.toThrow('Hidden workspace paths')
  })

  it('find_workspace_files finds files and excludes .work/', async () => {
    const tools = loopTools(deps())
    await mkdir(join(dir, '.work'), { recursive: true })
    await writeFile(join(dir, '.work/secret.txt'), 'secret')
    const res = await tools.find_workspace_files.execute?.({ pattern: 'ch', limit: 10 }, {} as never)
    expect(res?.matches).toContain('chapters/ch01.md')
    expect(res?.matches).not.toContain('.work/secret.txt')
  })

  it('rg_search searches content and excludes .work/', async () => {
    const tools = loopTools(deps())
    await writeFile(join(dir, 'test.txt'), 'this is a secret message')
    await mkdir(join(dir, '.work'), { recursive: true })
    await writeFile(join(dir, '.work/secret.txt'), 'this is a hidden message')

    const res = await tools.rg_search.execute?.({ query: 'secret', limit: 10 }, {} as never)
    expect(res?.results).toContain('test.txt')
    expect(res?.results).not.toContain('.work/secret.txt')
  })

  it('write_draft writes only under .work and rejects traversal', async () => {
    const tools = loopTools(deps())
    const res = await tools.write_draft.execute?.({ path: 'chapters/ch01.md', content: 'draft body\n' }, {} as never)
    expect(res?.path).toContain('.work/drafts/abc/chapters/ch01.md')
    // traversal attempt rejected
    await expect(tools.write_draft.execute?.({ path: '../../../etc/evil', content: 'x' }, {} as never)).rejects.toThrow()
  })

  it('prevents one loop from reading or writing another loop draft subtree', async () => {
    const workspaceDir = await mkdtemp(join(tmpdir(), 'margin-loop-tools-ownership-'))
    const foreignDraft = join(workspaceDir, '.work', 'drafts', 'loop-other', 'chapters', 'chapter.md')
    await mkdir(dirname(foreignDraft), { recursive: true })
    await writeFile(foreignDraft, 'private draft')
    const tools = loopTools({ ...deps(), workspaceDir, loopId: 'loop-current' })

    await expect(tools.read_draft.execute?.({ path: '../loop-other/chapters/chapter.md' }, {} as never)).rejects.toThrow()
    await expect(tools.write_draft.execute?.({ path: '../loop-other/chapters/chapter.md', content: 'tamper' }, {} as never)).rejects.toThrow()
    expect(await readFile(foreignDraft, 'utf8')).toBe('private draft')
    await rm(workspaceDir, { recursive: true, force: true })
  })

  it('resolveWorkPath blocks escapes outside .work', () => {
    expect(() => resolveWorkPath(deps(), 'drafts', '../../../etc/evil')).toThrow()
    expect(draftPathFor(deps(), 'ch01.md')).toMatch(/\.work\/drafts\/abc\/ch01\.md$/)
  })

  it('every tool has a JSON Schema-convertible inputSchema', () => {
    const tools = loopTools(deps())
    for (const [name, tool] of Object.entries(tools)) {
      expect(tool, `tool "${name}" should be defined`).toBeDefined()
      const schema = (tool as { inputSchema?: unknown }).inputSchema
      expect(schema, `tool "${name}" should have an inputSchema`).toBeDefined()
      // Regression: z.array(z.string) (a Zod class reference instead of a
      // typed array) throws "Cannot read properties of undefined (reading 'def')"
      // when the AI SDK converts the schema for JSON Schema generation.
      expect(() => (schema as { toJSONSchema: () => unknown }).toJSONSchema()).not.toThrow()
    }
  })
})

const ragContext = {
  workspaceDir: dir,
  config: { enabled: true, databasePath: undefined, embeddingUrl: 'http://emb', embeddingApiKey: undefined, embeddingModel: 'm', topK: 5, minimumScore: 0.45, maxPromptChars: 6000 },
  currentChapter: 7,
  profile: 'continuity' as const,
  searchBudget: { calls: 0, results: 0 },
  plannerEndpoint: { model: 'gpt-4o', baseUrl: 'http://openai' },
}

describe('loopToolsWithRag (Phase 4)', () => {
  it("registers search_workspace_memory when RAG context is present", () => {
    const tools = loopToolsWithRag({ ...deps(), rag: ragContext })
    expect(tools.search_workspace_memory).toBeDefined()
  })

  it("does not register search_workspace_memory when no RAG context is supplied", () => {
    const tools = loopToolsWithRag(deps())
    expect(tools.search_workspace_memory).toBeUndefined()
  })

  it("does not register search_workspace_memory when the config is disabled", () => {
    const tools = loopToolsWithRag({ ...deps(), rag: { ...ragContext, config: { ...ragContext.config, enabled: false } } })
    expect(tools.search_workspace_memory).toBeUndefined()
  })

  it("still exposes the regular continuity tools without a RAG context", () => {
    const tools = loopToolsWithRag(deps())
    expect(tools.read_workspace_file).toBeDefined()
    expect(tools.rg_search).toBeDefined()
  })
})

describe('writer prompt (Phase 6)', () => {
  it('includes a temporal-search note that routes clarification to set_needs_input', async () => {
    const promptPath = join(import.meta.dirname, '..', '..', '..', 'prompts', 'loop-writer.md')
    const prompt = await readFile(promptPath, 'utf8')
    expect(prompt).toContain('search_workspace_memory')
    expect(prompt).toContain('set_needs_input')
    expect(prompt).toContain('no current chapter anchor is known')
  })
})
