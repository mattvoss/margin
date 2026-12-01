// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { searchWorkspace } from './workspace-search-tool.server'

describe('searchWorkspace', () => {
  const files = [
    { name: 'outline.md', path: 'notes/outline.md' },
    { name: 'characters.md', path: 'characters/main.md' },
    { name: 'prompt.md', path: 'prompts/hidden.md' },
    { name: 'secret.md', path: '.private/secret.md' },
  ]

  it('returns bounded line matches with optional context', async () => {
    const result = await searchWorkspace(
      { query: 'letter', contextLines: 1 },
      {
        availableFiles: files,
        readFile: async (path) => path === 'notes/outline.md' ? 'Opening\nShe finds the letter\nClosing' : null,
      },
    )

    expect(result.matches).toEqual([{
      path: 'notes/outline.md',
      line: 2,
      text: 'She finds the letter',
      before: ['Opening'],
      after: ['Closing'],
    }])
    expect(result.filesSearched).toBe(2)
  })

  it('supports regex, case sensitivity, and path filters', async () => {
    const readFile = vi.fn(async (path: string) => path === 'characters/main.md' ? 'Elara\nLena' : null)
    const result = await searchWorkspace(
      { query: '^el', isRegex: true, caseSensitive: false, pathPrefix: 'characters', glob: '*.md' },
      { availableFiles: files, readFile },
    )

    expect(result.matches).toEqual([{ path: 'characters/main.md', line: 1, text: 'Elara' }])
    expect(readFile).toHaveBeenCalledTimes(1)
  })

  it('excludes hidden and prompt files and reports truncation', async () => {
    const result = await searchWorkspace(
      { query: 'match', maxResults: 1 },
      {
        availableFiles: [
          ...files,
          { name: 'more.md', path: 'notes/more.md' },
        ],
        readFile: async (path) => path === 'notes/more.md' ? 'match\nmatch' : 'match',
      },
    )

    expect(result.matches).toHaveLength(1)
    expect(result.truncated).toBe(true)
    expect(result.matches[0]?.path).toBe('characters/main.md')
  })

  it('rejects invalid regular expressions', async () => {
    await expect(searchWorkspace(
      { query: '[', isRegex: true },
      { availableFiles: files, readFile: async () => '' },
    )).rejects.toThrow('valid regular expression')
  })
})
