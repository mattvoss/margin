import { describe, expect, it } from 'vitest'
import { agentSettingsFor, defaultAgentSettings, normalizeAgentSettings, resolveAgentModel } from './agents'

describe('agent settings', () => {
  it('provides independent defaults for each mode', () => {
    const settings = defaultAgentSettings()
    settings.write.prose.enabled = false

    expect(settings.edit.writer.enabled).toBe(true)
    expect(settings.chat.chat.enabled).toBe(true)
    expect(settings.loop['loop-writer'].enabled).toBe(true)
    expect(settings.write.prose.enabled).toBe(false)
  })

  it('normalizes custom model references for loop roles', () => {
    const settings = normalizeAgentSettings({
      loop: { 'loop-critic': { enabled: true, model_ref: 'endpoint:reviewer' } },
    })

    expect(settings.loop['loop-critic'].model_ref).toBe('endpoint:reviewer')
    expect(settings.loop['loop-reader-sim'].enabled).toBe(true)
  })

  it('preserves settings while normalizing temperature and thinking level', () => {
    const settings = normalizeAgentSettings({
      edit: { writer: { enabled: false, temperature: 4, thinking_level: 'invalid', model: 'custom-model' } },
    })

    expect(settings.edit.writer.enabled).toBe(false)
    expect(settings.edit.writer.temperature).toBe(2)
    expect(settings.edit.writer.thinking_level).toBe('medium')
    expect(settings.edit.writer.model).toBe('custom-model')
  })

  it('returns a safe disabled configuration for unknown agents', () => {
    expect(agentSettingsFor({}, 'chat', 'missing').enabled).toBe(false)
  })

  it('defaults each agent to enabled only in its home mode', () => {
    // Built-in defaults stay on in their own mode...
    expect(agentSettingsFor({}, 'write', 'prose').enabled).toBe(true)
    expect(agentSettingsFor({}, 'edit', 'writer').enabled).toBe(true)
    expect(agentSettingsFor({}, 'chat', 'chat').enabled).toBe(true)
    // ...and off everywhere else.
    expect(agentSettingsFor({}, 'write', 'chat').enabled).toBe(false)
    expect(agentSettingsFor({}, 'edit', 'chat').enabled).toBe(false)
    expect(agentSettingsFor({}, 'write', 'writer').enabled).toBe(false)
  })

  it('keeps an agent the user enabled in a non-home mode', () => {
    const settings = normalizeAgentSettings({
      write: { chat: { enabled: true, thinking_enabled: true, thinking_level: 'low', temperature: 0.5 } },
    })
    expect(settings.write.chat.enabled).toBe(true)
    expect(settings.write.chat.temperature).toBe(0.5)
    // Other modes still default that agent to disabled.
    expect(agentSettingsFor(settings, 'edit', 'chat').enabled).toBe(false)
  })

  it('resolves default and configured model references at run time', () => {
    const settings = { endpoints: { local: { model: 'configured-model' } }, harnesses: { pi: { model: 'harness-model' } } }
    expect(resolveAgentModel(settings, { ...defaultAgentSettings().chat.chat, model_ref: 'default' }, 'active-model')).toBe('active-model')
    expect(resolveAgentModel(settings, { ...defaultAgentSettings().chat.chat, model_ref: 'endpoint:local' }, 'active-model')).toBe('configured-model')
    expect(resolveAgentModel(settings, { ...defaultAgentSettings().chat.chat, model_ref: 'harness:pi' }, 'active-model')).toBe('harness-model')
  })
})
