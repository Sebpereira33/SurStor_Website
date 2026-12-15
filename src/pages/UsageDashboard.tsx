import { PricingInfo, useCatalog } from '../analytics/Catalog'
import { estimate } from '../analytics/pricing'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { ArrowUpRight } from 'lucide-react'
import Analytics, { Filters } from '../analytics/Analytics'
import { useReport } from '../analytics/useReport'
import type { Row } from '../analytics/stats'
import './usage-dashboard.css'

// Entirely fictional requests. This route has no access to the private workspace.
function example() {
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
  for (let i=0;i<365;i++) {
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

export default function UsageDashboard() {
  const [sample] = useState(example)
  const catalog = useCatalog()
  const priced = useMemo(()=>sample.map(({event})=>({event:{...event,cost:estimate(event,catalog,true)}})),[sample,catalog])
  const report = useReport(priced)
  useEffect(() => { const old = document.title; document.title = 'Usage dashboard | SurStor'; window.scrollTo(0,0); return () => { document.title = old } }, [])
  return <div className="sr-demo">
    <header><Link to="/"><img src="/surstor-logo-transparent.png" alt="" width="34" height="34"/>SurStor</Link>
      <Link to="/dashboard/personal">Open my workspace <ArrowUpRight size={16}/></Link></header>
    <main>
      <h1>Usage dashboard</h1>
      <p>Sample workspace · Explore a year of fictional activity. Costs use the latest available standard API rates.</p>
      <Filters report={report}/>
      {report.rows.length ? <>
        <PricingInfo catalog={catalog} rows={report.rows} sample/>
        <Analytics report={report}/>
        <h2>Recent activity</h2>
        <div className="sr-demo-scroll"><table>
          <thead><tr>{['Date','Model','Tool','Input','Output','Est. cost'].map(v=><th key={v}>{v}</th>)}</tr></thead>
          <tbody>{report.rows.slice(0,10).map(({event:e},i)=><tr key={i}>
            <td>{new Date(e.occurred_at).toLocaleDateString()}</td><td>{e.model}</td><td>{e.integration}</td>
            <td>{e.input_tokens?.toLocaleString()}</td><td>{e.output_tokens?.toLocaleString()}</td><td>{e.cost ? e.cost.amount+' USD' : 'Unpriced'}</td>
          </tr>)}</tbody>
        </table></div>
      </> : <p>No sample activity matches these filters. Reset to see all models.</p>}
      <Link to="/dashboard/personal">Open my workspace <ArrowUpRight size={16}/></Link>
    </main>
  </div>
}
