// Loaded only by the CI host overlay, after the Helios tarball is installed.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

export const inject = ['agents', 'tools', 'helios', 'loader']

export function apply(ctx) {
  // Returning this promise would deadlock the loader while it mounts this probe.
  void ctx.loader.await().then(async () => {
    const signal = AbortSignal.timeout(15_000)
    const { agent, dispose } = await ctx.agents.create({ sessionId: randomUUID(), meta: { cwd: process.cwd(), agentPreset: 'helios' }, signal })
    try {
      const calls = [{ id: randomUUID(), type: 'tool-call', name: 'helios_list', arguments: JSON.stringify({ kind: 'workflows' }) }]
      let results
      if (typeof ctx.tools.resolve === 'function') {
        const toolSet = await ctx.tools.resolve({ agent, modelSelection: { provider: 'compat', model: 'probe' }, signal })
        try {
          ;({ results } = await ctx.tools.execute({ agent, signal, toolSet, calls }))
        } finally {
          toolSet.dispose()
        }
      } else {
        ;({ results } = await ctx.tools.execute({ agent, signal, calls }))
      }
      {
        const result = results[0]?.result
        assert.ok(result && !result.isError, `helios_list failed: ${JSON.stringify(result?.content)}`)
        const response = JSON.parse(result.content.find(block => block.type === 'text')?.text ?? 'null')
        assert.equal(response?.workflows?.default?.entry, 'requirements')
        assert.ok(response.workflows.default.stages.development)
      }
    } finally {
      await dispose()
    }
    console.log('helios-compat: workflow probe passed')
  }).catch(error => console.error('helios-compat: workflow probe failed', error))
}
