import initial from './prices.json' with { type: 'json' }
import { exact, type EventData } from './stats'

// Integer microdollars per million standard text tokens. No floats in billing math.
type Tier = { above: number; input: number; output: number; cache_read?: number; cache_write?: number }
type Version = { from: string; through?: string; rates: Partial<Record<string, Tier[]>> }
export type Catalog = { checked: string; versions: Version[] }
export const bundled: Catalog = initial
const validDate = (value: string) => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value)
const validRate = (v: number) => Number.isSafeInteger(v) && v >= 0 && v <= 1e10

export function validCatalog(value: Catalog): boolean {
  if (!value || !validDate(value.checked) || value.checked > new Date().toISOString().slice(0,10)
    || !Array.isArray(value.versions) || !value.versions.length) return false
  let last = ''
  for (const version of value.versions) {
    if (!version || !validDate(version.from) || version.from <= last || version.from > value.checked
      || !version.rates || !Object.keys(version.rates).length) return false
    if (version.through !== undefined && (!validDate(version.through) || version.through < version.from || version.through > value.checked)) return false
    last = version.through ?? version.from
    for (const tiers of Object.values(version.rates)) {
      if (!Array.isArray(tiers) || tiers[0]?.above !== 0) return false
      let above = -1
      for (const tier of tiers) {
        if (!tier || !validRate(tier.above) || tier.above <= above ||
          !validRate(tier.input) || !tier.input || !validRate(tier.output) || !tier.output ||
          (tier.cache_read !== undefined && !validRate(tier.cache_read)) ||
          (tier.cache_write !== undefined && !validRate(tier.cache_write))) return false
        above = tier.above
      }
    }
  }
  return true
}

const kimiProviders = new Set(['moonshotai', 'moonshot', 'moonshot-ai', 'kimi', 'kimi-code', 'kimi-code-plan-global'])

function rateKey(e: EventData) {
  const source = e.provider.toLowerCase()
  const model = e.model.toLowerCase()
  const prefix = model.includes('/') ? model.split('/')[0] : ''
  const kimiModel = kimiProviders.has(prefix) ? model.slice(prefix.length + 1) : model
  // Compatible clients can label a Kimi request with the host's default provider.
  const compatible = (source === 'anthropic' && e.integration === 'claude-code')
    || (source === 'openai' && e.integration === 'codex')
  if (kimiProviders.has(source) || (compatible && (kimiProviders.has(prefix) || kimiModel.startsWith('kimi-k')))) {
    const name = /^k\d/.test(kimiModel) ? 'kimi-' + kimiModel : kimiModel
    return 'moonshotai/' + name
  }
  const provider = source === 'gemini' ? 'google' : source
  const strip = prefix === provider || (prefix === 'gemini' && provider === 'google')
  return provider + '/' + (strip ? model.slice(prefix.length + 1) : model)
}

export function estimate(e: EventData, catalog: Catalog, sample = false) {
  if (e.cost || e.input_tokens === null || e.output_tokens === null) return null
  const date = sample ? catalog.checked : new Date(e.occurred_at).toISOString().slice(0,10)
  if (date > catalog.checked) return null
  let i = catalog.versions.length-1
  while (i >= 0 && catalog.versions[i].from > date) i--
  if (i < 0) return null
  const version = catalog.versions[i]
  if (version.through && date > version.through) return null
  const tiers = version.rates[rateKey(e)]
  if (!tiers) return null
  let tier = tiers[0]
  for (const candidate of tiers) if (e.input_tokens > candidate.above) tier = candidate
  const read = e.cache_read_tokens ?? 0
  const write = e.cache_write_tokens ?? 0
  const base = e.input_tokens - read - write
  if (base < 0 || (read && tier.cache_read === undefined) || (write && tier.cache_write === undefined)) return null
  const units = BigInt(base)*BigInt(tier.input) + BigInt(e.output_tokens)*BigInt(tier.output)
    + BigInt(read)*BigInt(tier.cache_read ?? 0) + BigInt(write)*BigInt(tier.cache_write ?? 0)
  return { amount:exact((units + 500000n)/1000000n), currency:'USD', kind:'estimated' as const,
    pricing_version:'surstor-catalog-'+version.from }
}
