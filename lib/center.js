// Shared by the settings page and the agent. No caller-provided URLs or paths.
export async function center(runtime, op, input = {}) {
  if (op === 'inventory') return (await import('./inventoryV2.js')).inventoryV2(runtime)
  const actions = { settings: ['read','save'], benchmark: ['start','status','cancel','report'] }
  if (!Object.hasOwn(actions, op) || !actions[op].includes(input?.action) || typeof input.id !== 'string' || !input.id.trim()) throw Error('请选择模型和操作。')
  if (op === 'settings') return (await import('./settingsV2.js')).settingsV2(input, runtime)
  return (await import('./benchmarkV2.js')).benchmarkV2(input, runtime)
}
