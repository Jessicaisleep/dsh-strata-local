// Supplemental metadata only. The manager remains authoritative for live state.
const text = value => typeof value === 'string' ? value.trim() : ''
const array = value => Array.isArray(value) ? value : []
const number = value => Number.isFinite(value) && value >= 0

function capacity(gb, bytes, disk = false) {
  const n = number(bytes) ? bytes / 1e9 : gb
  if (!number(n)) return ''
  if (n > 0 && n < 0.1) return '<0.1 GB'
  return `${Number(n.toFixed(disk && n >= 10 ? 0 : 1))} GB`
}

function contextSize(value) {
  if (!Number.isSafeInteger(value) || value <= 0) return ''
  if (value % 1048576 === 0) return `${value / 1048576}M`
  if (value % 1024 === 0) return `${value / 1024}K`
  return String(value)
}

function project(state, modelDir) {
  const catalog = new Map()
  for (const family of array(state?.catalog?.families)) {
    const title = text(family?.title)
    const brand = text(family?.brand) || title.match(/^(Meta|Qwen|DeepSeek|Google|Mistral|Alibaba|OpenAI|Microsoft|NVIDIA|Moonshot|Tencent|ByteDance)\b/i)?.[1] || ''
    for (const size of array(family?.sizes)) {
      if (size?.id) catalog.set(size.id, {
        title: title.replace(/^Meta\s+/i, '').replace(/^Qwen\s+(?=Qwen)/i, '')
          .replace(/-A\d+(?:\.\d+)?B$/i, '').replace(/(\d+\.\d+) \d+B$/i, '$1')
          .replace(/-/g, ' '),
        quant: text(size.model), brand: brand.toLowerCase(),
      })
    }
  }
  const installed = state?.installed
  const usage = installed?.usage
  const models = array(installed?.models).filter(row => text(row?.model)).map(row => {
    const id = row.model
    const meta = catalog.get(id)
    const space = usage?.models?.[id]
    return {
      id, title: meta?.title || text(row.display_name) || text(row.model_name) || id,
      brand: meta?.brand || '', quant: meta?.quant || text(row.quant),
      context: contextSize(row.context), disk: capacity(row.diskGb ?? space?.gb, row.diskBytes ?? space?.bytes, true),
    }
  })
  const hw = state?.hardware
  const devices = array(hw?.gpus).filter(g => g && g.usable !== false)
  const device = devices.find(g => g.vendor === hw?.engine_vendor) ?? devices[0]
  return {
    models,
    hardware: {
      gpu: text(device?.name), vram: capacity(device?.vram_gb),
      ram: capacity(hw?.ram_gb), freeRam: capacity(hw?.ram_available_gb),
    },
    storage: {
      path: text(state?.downloadDirectory) || text(installed?.data_folder) || text(modelDir),
      used: capacity(usage?.total_gb, usage?.total_bytes, true),
      free: capacity(hw?.disk_free_gb, state?.downloadFreeBytes, true),
    },
  }
}

export async function inventoryV2(runtime) {
  const { port, modelDir } = runtime.getConfig()
  const n = Number(port)
  if (Number.isInteger(n) && n > 0 && n <= 65535) {
    try {
      const response = await fetch(`http://127.0.0.1:${n}/api/native`, {
        redirect: 'error', signal: AbortSignal.timeout(6000), cache: 'no-store',
      })
      if (response.ok) return project(await response.json(), modelDir)
    } catch { /* Standalone mode has no desktop inventory. Never reuse stale metadata. */ }
  }
  return project(null, modelDir)
}
