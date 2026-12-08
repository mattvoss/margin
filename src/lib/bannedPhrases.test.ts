import { describe, expect, it } from 'vitest'
import {
  BUILTIN_BANNED_RULES,
  activeBannedPhraseRules,
  findBannedPhraseMatches,
  normalizeBannedPhraseSettings,
} from './bannedPhrases'

describe('banned phrase matching', () => {
  it('matches phrases case-insensitively and finds their containing sentence', () => {
    const rule = BUILTIN_BANNED_RULES.find((item) => item.text === 'Eyes sparkling with mischief')!
    const matches = findBannedPhraseMatches('A moment passed. Her EYES SPARKLING WITH MISCHIEF felt false.', [rule])
    expect(matches).toHaveLength(1)
    expect(matches[0].sentenceText).toContain('Her EYES SPARKLING WITH MISCHIEF')
  })

  it('normalizes curly apostrophes and whitespace', () => {
    const rule = BUILTIN_BANNED_RULES.find((item) => item.text === "Couldn't help but")!
    expect(findBannedPhraseMatches('He couldn’t   help but smile.', [rule])).toHaveLength(1)
  })

  it('uses word boundaries for word rules and explicit substring matching for fragments', () => {
    const word = { id: 'word', text: 'dance', matchType: 'word' as const, enabled: true, source: 'custom' as const }
    const fragment = { id: 'fragment', text: 'sparkl', matchType: 'fragment' as const, enabled: true, source: 'custom' as const }
    expect(findBannedPhraseMatches('Dancing is not a dance.', [word])).toHaveLength(1)
    expect(findBannedPhraseMatches('Her eyes sparkled.', [fragment])).toHaveLength(1)
  })

  it('does not enable broad built-in words by default', () => {
    const rules = activeBannedPhraseRules(normalizeBannedPhraseSettings(null))
    expect(rules.some((rule) => rule.text === 'Dance')).toBe(false)
    expect(rules.some((rule) => rule.text === 'Eyes sparkling with mischief')).toBe(true)
  })

  it('keeps custom rules bounded and normalizes invalid values', () => {
    const config = normalizeBannedPhraseSettings({
      enabled: true,
      customRules: [{ text: '  My phrase  ', matchType: 'phrase' }, { text: '' }, null],
    })
    expect(config.enabled).toBe(true)
    expect(config.customRules).toHaveLength(1)
    expect(config.customRules[0].text).toBe('My phrase')
  })
})

