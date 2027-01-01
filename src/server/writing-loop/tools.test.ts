import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loopTools, draftPathFor, resolveWorkPath } from './tools.server'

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

  it('write_draft writes only under .work and rejects traversal', async () => {
    const tools = loopTools(deps())
    const res = await tools.write_draft.execute?.({ path: 'chapters/ch01.md', content: 'draft body\n' }, {} as never)
    expect(res?.path).toContain('.work/drafts/abc/chapters/ch01.md')
    // traversal attempt rejected
    await expect(tools.write_draft.execute?.({ path: '../../../etc/evil', content: 'x' }, {} as never)).rejects.toThrow()
  })

  it('resolveWorkPath blocks escapes outside .work', () => {
    expect(() => resolveWorkPath(deps(), '../../../etc/evil')).toThrow()
    expect(draftPathFor(deps(), 'ch01.md')).toMatch(/\.work\/drafts\/abc\/ch01\.md$/)
  })
})
