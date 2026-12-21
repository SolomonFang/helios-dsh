import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const nodeRequire = createRequire(import.meta.url)

interface SlotRegistration {
  name: string
  [key: string]: unknown
}

function loadClientBundle(): { id: string; exports: { apply: (ctx: unknown) => void } } {
  const source = readFileSync(new URL('../dist/client.js', import.meta.url), 'utf8')
  let loaded: { id: string; exports: { apply: (ctx: unknown) => void } } | undefined
  const window = {
    __ModuleLoader__: {
      load: (entry: { id: string; factory: (req: (specifier: string) => unknown) => unknown }) => {
        const exports = entry.factory(nodeRequire) as { apply: (ctx: unknown) => void }
        loaded = { id: entry.id, exports }
      },
    },
  }
  new Function('window', source)(window)
  if (!loaded) throw new Error('the client bundle did not register with window.__ModuleLoader__.load')
  return loaded
}

function makeContext() {
  const slots: SlotRegistration[] = []
  const mounted: unknown[] = []
  const nodeDefinitions: Array<{ kind?: string }> = []
  const locales: string[] = []
  const localeSubscriptions: number[] = []
  const heliosRemote = {
    listAllRunItems: async () => ({ ok: true, value: [] }),
    inspectRun: async () => ({ ok: true, value: {} }),
    attentionCount: async () => ({ ok: true, value: 0 }),
    sessionDeliveryMode: async () => ({ ok: true, value: { selected: null, defaultMode: 'standard' } }),
    setSessionDeliveryMode: async (_sessionId: string, mode: string | null) => ({
      ok: true,
      value: { selected: mode, defaultMode: 'standard' },
    }),
    discoverRepositories: async () => ({ ok: true, value: { repositories: [], warnings: [] } }),
  }
  const remote = {
    $mount(contribution: unknown) {
      mounted.push(contribution)
      return () => {}
    },
    commands: {
      execute: async () => ({ ok: true, value: { result: { kind: 'success', text: 'ok' } } }),
    },
  }
  const slotService = {
    inject(_name: string, callback: () => unknown) {
      callback()
      return () => {}
    },
    register(registration: SlotRegistration) {
      slots.push(registration)
      return () => {}
    },
  }
  const ctx = {
    locale: {
      register(namespace: string) {
        locales.push(namespace)
        return () => {}
      },
      bind: () => (key: string) => key,
      getSnapshot: () => ({ active: 'en', locales: [] }),
      subscribe() {
        localeSubscriptions.push(1)
        return () => {}
      },
    },
    effect(callback: () => unknown) {
      const result = callback()
      return typeof result === 'function' ? result : () => {}
    },
    inject(_dependencies: string[], callback: (scope: unknown) => void) {
      if (_dependencies.includes('remote.helios')) callback({ remote: { helios: heliosRemote }, slots: slotService })
      return () => {}
    },
    remote,
    uiConversation: {
      events: {
        register(definition: { kind?: string }) {
          nodeDefinitions.push(definition)
          return () => {}
        },
      },
    },
    slots: slotService,
    configForms: {
      whileServed(_ids: string[], callback: () => unknown) {
        callback()
        return () => {}
      },
      get(id: string) {
        return { id }
      },
    },
  }
  return { ctx, slots, mounted, nodeDefinitions, locales, localeSubscriptions }
}

describe('client entry', () => {
  it('mounts its remote contribution and registers every slot', () => {
    const bundle = loadClientBundle()
    expect(bundle.id).toBe('helios-dsh')
    const { ctx, slots, mounted, nodeDefinitions, locales, localeSubscriptions } = makeContext()

    expect(() => bundle.exports.apply(ctx)).not.toThrow()

    expect(locales).toEqual(['helios'])
    expect(localeSubscriptions).toHaveLength(1)
    expect(mounted).toHaveLength(1)
    expect((mounted[0] as { package?: string }).package).toBe('helios-dsh')
    expect(bundle.exports).toEqual(expect.objectContaining({
      HeliosRunCard: expect.any(Function),
      HeliosRunCardContent: expect.any(Function),
      HeliosSettings: expect.any(Function),
      RunCenterHeader: expect.any(Function),
      RunCenterStore: expect.any(Function),
      RunCenterView: expect.any(Function),
      apply: expect.any(Function),
      runNodeDefinition: expect.any(Object),
    }))
    expect(nodeDefinitions.map(definition => definition.kind)).toContain('helios-run')
    expect(slots).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'conversation.chat.node', key: 'helios-run', locale: 'helios' }),
      expect.objectContaining({ name: 'conversation.view', id: 'helios-runs', locale: 'helios' }),
      expect.objectContaining({ name: 'conversation.session.header.utilities', id: 'helios-run-center', locale: 'helios' }),
      expect.objectContaining({ name: 'conversation.hero.options', id: 'helios-delivery-mode', locale: 'helios' }),
      expect.objectContaining({ name: 'settings.section', id: 'helios', locale: 'helios' }),
    ]))
    expect(slots.some(slot => slot.name === 'conversation.input.right' && slot.id === 'helios-delivery-mode')).toBe(false)
  })
})
