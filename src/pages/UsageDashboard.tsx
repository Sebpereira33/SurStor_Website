import { PricingInfo } from '../analytics/Catalog'
import { useSample } from '../analytics/sample'
import { useEffect } from 'react'
import { Link } from 'react-router'
import { ArrowUpRight } from 'lucide-react'
import Analytics, { Filters } from '../analytics/Analytics'
import { useReport } from '../analytics/useReport'
import './usage-dashboard.css'

export default function UsageDashboard() {
  const { priced, catalog } = useSample()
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
