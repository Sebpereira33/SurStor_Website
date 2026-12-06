import ModelUsageChart, { type ModelCost } from '@/components/ModelUsageChart'
import UploadTokens from '@/components/UploadTokens'
import RecentUsage from '@/components/RecentUsage'
import { useEffect, useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import useDashboardAuth from '../hooks/useDashboardAuth'
import { Link, Navigate } from 'react-router'
import './usage-dashboard.css'
import UsageConnectionGuide from '@/components/UsageConnectionGuide'
type Group = {model:string;provider:string;tool:string;requests:number;input:number|null;output:number|null}
type Summary = {groups:Group[];model_costs?:ModelCost[];costs:{currency:string;kind:string;amount:string}[];unpriced:number}
function Workspace({client}:{client:SupabaseClient}) {
  const [days,setDays]=useState(30), [refresh,setRefresh]=useState(0)
  const [data,setData]=useState<Summary|null>(null), [error,setError]=useState('')
  useEffect(()=>{ let current=true;setData(null);setError('')
    async function load(){
      try {
        let result=await client.rpc('surstor_summary',{days})
        if(result.error?.code==='42501'){
          const opened=await client.rpc('surstor_open_workspace')
          if(opened.error) throw opened.error
          result=await client.rpc('surstor_summary',{days})
        }
        if(result.error) throw result.error
        if(current)setData(result.data as Summary)
      } catch { if(current)setError('Could not open your workspace. Refresh to try again, or contact contact@surstor.net.') }
    }
    void load()
    return ()=>{current=false}
  },[client,days,refresh])
  return <><section className="usage-filters"><label>Reporting period<select value={days} onChange={e=>setDays(+e.target.value)}><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option></select></label><button onClick={()=>setRefresh(v=>v+1)}>Refresh usage</button></section>
    <div role="status">{error || (!data?'Loading your workspace…':data.groups.length?'':'No requests reported for this period. Connect your reporting tool below.')}</div>
    {data && <><ModelUsageChart groups={data.groups} costs={data.model_costs??[]} unpriced={data.unpriced}/><section className="usage-panel"><h2>Usage by model and tool</h2><div className="usage-scroll"><table><thead><tr>{['Provider / model','Tool','Requests','Known input tokens','Known output tokens'].map(s=><th key={s}>{s}</th>)}</tr></thead><tbody>{data.groups.map(g=><tr key={JSON.stringify([g.provider,g.model,g.tool])}><td>{g.provider} / {g.model}</td><td>{g.tool}</td><td>{g.requests}</td><td>{g.input?.toLocaleString()??'—'}</td><td>{g.output?.toLocaleString()??'—'}</td></tr>)}</tbody></table></div><p>A dash means no count was reported.</p></section>
    <section className="usage-panel"><h2>Reported costs and estimates</h2><p>{data.unpriced} unpriced requests.</p>{data.costs.map(c=><p key={c.currency+c.kind}>{c.currency} {c.amount} · {c.kind==='estimated'?'Estimated':'Provider-reported'}</p>)}</section>
    <RecentUsage client={client} refresh={refresh} onDelete={()=>setRefresh(v=>v+1)}/>
    </>}
  </>
}
export default function PersonalUsage() {
  const { client, session, ready, error, callbackFailed, retry } = useDashboardAuth()
  const [message, setMessage] = useState('')
  useEffect(() => {
    const previous = document.title
    document.title = 'My usage | SurStor'
    window.scrollTo(0, 0)
    return () => { document.title = previous }
  }, [])
  if (ready && client && !session && !error) return <Navigate to={callbackFailed ? '/sign-in?error=callback' : '/sign-in'} replace />
  const guest = Boolean(session?.user.is_anonymous)
  return <div className="usage-page">
    <header><Link to="/">SurStor</Link><Link to="/dashboard">View sample data</Link></header>
    <main><p className="usage-kicker">SURSTOR / PERSONAL WORKSPACE</p><h1>My usage</h1>
      {!ready && <p role="status">Loading your workspace…</p>}
      {error && <section className="usage-panel"><p role="alert">{error}</p><button onClick={retry}>Try again</button><p><Link to="/sign-in">Go to sign in</Link></p></section>}
      {client && session && <>
        {guest ? <section className="usage-panel"><h2>Keep your workspace</h2><p>Add a login to keep your existing usage when you switch devices.</p><Link to="/sign-up">Add email and password</Link></section>
          : <div className="usage-filters"><span>{session.user.email}</span><button onClick={async () => { const result = await client.auth.signOut({ scope: 'local' }); setMessage(result.error ? 'Could not sign out. Please try again.' : '') }}>Sign out</button></div>}
        <UploadTokens client={client}/><Workspace key={session.user.id} client={client}/>
      </>}
      <p role="status">{message}</p><UsageConnectionGuide/>
    </main>
  </div>
}
