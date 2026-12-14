// Calendar days in the viewer's time zone. Use integer ordinals to avoid DST drift.
const DAY = 86400000
export function dayOf(date: Date) {
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY)
}
export const iso = (day: number) => new Date(day * DAY).toISOString().slice(0,10)
export const fromISO = (date: string) => Date.parse(date + 'T00:00:00Z') / DAY
const short = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' })
export const dayLabel = (day: number) => short.format(new Date(day * DAY))

export type EventData = {
  occurred_at: string; provider: string; model: string; integration: string; session_id?: string
  input_tokens: number | null; output_tokens: number | null
  cache_read_tokens: number | null; cache_write_tokens: number | null
  cost: { currency: string; kind: string; amount: string } | null
}
export type Row = { event: EventData }
export const modelID = (e: EventData) => JSON.stringify([e.provider, e.model])
export const priceID = (e: EventData) => e.cost ? e.cost.currency + ':' + e.cost.kind : ''
export const dateOf = (r: Row) => dayOf(new Date(r.event.occurred_at))
export function micros(amount: string) {
  const [whole, part = ''] = amount.split('.')
  return BigInt(whole) * 1000000n + BigInt(part.padEnd(6,'0'))
}
export const exact = (v: bigint) => String(v / 1000000n) + '.' + String(v % 1000000n).padStart(6,'0')
export const amount = (v: bigint) => Number(v) / 1e6

export function summarize(rows: Row[], price: string) {
  let input = 0, output = 0, read = 0, write = 0, fresh = 0, unresolved = 0
  let cacheBase = 0, reuse = 0, cacheSamples = 0, complete = 0, known = 0, priced = 0, cost = 0n
  for (const {event: e} of rows) {
    const {input_tokens: i, output_tokens: o, cache_read_tokens: r, cache_write_tokens: w} = e
    if (i !== null || o !== null) known++
    if (i !== null && o !== null) complete++
    output += o ?? 0
    if (i !== null) {
      input += i
      read += r ?? 0
      write += w ?? 0
      if (r !== null) { cacheBase += i; reuse += r; cacheSamples++ }
      if (r !== null && w !== null) fresh += i - r - w
      else unresolved += i - (r ?? 0) - (w ?? 0)
    }
    if (e.cost && priceID(e) === price) { cost += micros(e.cost.amount); priced++ }
  }
  return {
    input, output, read, write, fresh, unresolved, complete, cacheSamples, count: rows.length,
    tokens: known ? input + output : null,
    cache: cacheBase ? 100 * reuse / cacheBase : null,
    cost, priced, spend: priced ? amount(cost) : null, average: priced ? amount(cost) / priced : null
  }
}
export type Stats = ReturnType<typeof summarize>
export function group<T, K>(rows: T[], key: (row: T) => K) {
  const map = new Map<K, T[]>()
  for (const row of rows) {
    const k = key(row)
    const bucket = map.get(k)
    if (bucket) bucket.push(row)
    else map.set(k, [row])
  }
  return map
}

export function timeline(rows: Row[], price: string, start: number, end: number) {
  // Very long histories are grouped without ever allocating an unbounded list of days.
  const span = end - start + 1
  if (!Number.isFinite(span) || span < 1) return []
  const step = span <= 90 ? 1 : span <= 630 ? 7 : Math.ceil(span / 90)
  const buckets = group(rows, r => Math.floor((dateOf(r) - start) / step))
  return Array.from({length: Math.ceil(span / step)}, (_, i) => {
    const from = start + i * step, to = Math.min(end, from + step - 1)
    const entries = buckets.get(i) ?? []
    return { from, to, entries, ...summarize(entries, price) }
  })
}

export function activity(rows: Row[], end: number) {
  const first = end - 364
  const days = group(rows.filter(r => dateOf(r) >= first && dateOf(r) <= end), dateOf)
  let longest = 0, run = 0, peak = 0, mostActive = first
  for (let d = first; d <= end; d++) {
    const count = days.get(d)?.length ?? 0
    if (count > peak) { peak = count; mostActive = d }
    run = count ? run + 1 : 0
    longest = Math.max(longest, run)
  }
  return {first, days, longest, peak, mostActive}
}

export function forecast(rows: Row[], price: string, now: Date) {
  const today = dayOf(now), elapsed = now.getDate() - 1
  const first = today - elapsed, length = new Date(now.getFullYear(), now.getMonth()+1, 0).getDate()
  const current = rows.filter(r => dateOf(r) >= first && dateOf(r) <= today)
  const finished = current.filter(r => dateOf(r) < today)
  const stats = summarize(current, price)
  const ready = elapsed >= 7 && new Set(finished.map(dateOf)).size >= 3 && stats.priced === current.length
  const daily = ready ? amount(summarize(finished, price).cost) / elapsed : null
  const projected = daily === null ? null : Math.max(daily * length, amount(stats.cost))
  return {stats, daily, projected, length, elapsed}
}
