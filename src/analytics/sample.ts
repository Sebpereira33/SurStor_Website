import { useMemo, useState } from 'react'
import { useCatalog } from './Catalog'
import { estimate } from './pricing'
import type { Row } from './stats'

// Generate newest days first so the homepage and dashboard share the same fictional requests.
function example(days: number) {
  const day = new Date()
  const models = [
    ['claude-sonnet-4-6', 'Anthropic', 'Claude Code'],
    ['gpt-5.4', 'OpenAI', 'Codex'],
    ['gemini-3.1-flash-lite', 'Google', 'Cursor'],
    ['claude-haiku-4-5', 'Anthropic', 'Claude Code'],
  ] as const
  const rows:Row[] = []
  let seed=1925
  const random = () => ((seed=seed*16807%2147483647)/2147483647)
  for (let i=0;i<days;i++) {
    const weekend=day.getDay()===0 || day.getDay()===6
    const count=i===0 ? 5 : random() < (weekend?0.5:0.08) ? 0 : Math.ceil(random()*(weekend?4:9))+1
    for(let j=0;j<count;j++) {
      const [model,provider,integration]=models[i===0?j%4:Math.floor(random()**1.35*4)]
      const input=Math.floor(12000+random()*80000), output=Math.floor(2200+random()*12200)
      const read=Math.floor(input*(0.28+random()*0.55)),write=provider==='Anthropic'?Math.floor(input*0.09):0
      rows.push({event:{occurred_at:day.toISOString(), provider, model, integration,
        input_tokens:input, output_tokens:output, cache_read_tokens:read, cache_write_tokens:write,
        cost:null}})
    }
    day.setDate(day.getDate()-1)
  }
  return rows
}

export function useSample(days = 365) {
  const [sample] = useState(() => example(days))
  const catalog = useCatalog()
  const priced = useMemo(()=>sample.map(({event})=>({event:{...event,cost:estimate(event,catalog,true)}})),[sample,catalog])
  return { priced, catalog }
}
