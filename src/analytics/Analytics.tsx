import { useState, useEffect, useRef } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, RotateCcw } from 'lucide-react'
import { activity, dayLabel, exact, forecast, group, iso, modelID, summarize, timeline, type Stats } from './stats'
import type { Report } from './useReport'
import './report.css'

const colors = ['#16533e','#68aa7c','#c0db63','#db9248','#6095a4','#83639b','#aab7ab']
const n = (v: number) => v.toLocaleString('en-US')
const compact = new Intl.NumberFormat('en-US', {notation:'compact',maximumFractionDigits:1})
const short = (v:number) => v < 10000 ? n(v) : compact.format(v)
const pct = (v:number|null) => v === null ? '—' : v.toFixed(1) + '%'
function money(v:number|null,currency:string) {
  if (v === null) return '—'
  if (v > 0 && v < 0.000001) return '<0.000001 ' + currency
  return new Intl.NumberFormat('en-US',{style:'currency',currency,minimumFractionDigits:2,
    maximumFractionDigits:v < 0.1 ? 6 : 2}).format(v)
}
const pricing = (price:string) => price.slice(0,3) + (price.endsWith('estimated') ? ' · Estimated' : ' · Provider-reported')
type Props = { report: Report }

export function Filters({report:r,capacity}:{report:Report;capacity?:number}) {
  return <div className="sr-report">
    <div className="sr-filters">
      <label>Period<select aria-label="Period" value={r.period} onChange={e=>r.setPeriod(e.target.value)}>
        {[7,30,90].map(d=><option key={d} value={d}>Last {d} days</option>)}
        <option value="all">All time</option><option value="custom">Custom dates</option>
      </select></label>
      {r.period === 'custom' && <>
        <label>From<input type="date" value={r.from} max={iso(r.today)} onChange={e=>r.setFrom(e.target.value)}/></label>
        <label>Through<input type="date" value={r.until} max={iso(r.today)} onChange={e=>r.setUntil(e.target.value)}/></label>
      </>}
      <label>Tool<select aria-label="Tool" value={r.tool} onChange={e=>r.setTool(e.target.value)}><option value="">All tools</option>
        {r.tools.map(tool=><option key={tool}>{tool}</option>)}</select></label>
      <label>Model<select aria-label="Model" value={r.model} onChange={e=>r.setModel(e.target.value)}><option value="">All models</option>
        {[...r.models].map(([key,e])=><option key={key} value={key}>{e.model} · {e.provider}</option>)}</select></label>
      {!!r.sessions.length && <label>Session<select aria-label="Session" value={r.session} onChange={e=>r.setSession(e.target.value)}>
        <option value="">All sessions</option>{r.sessions.map(id=><option key={id} value={id}>{id.slice(0,12)}</option>)}</select></label>}
      {!!r.sources.length && <label>Cost source<select aria-label="Cost source" value={r.price} onChange={e=>r.setSource(e.target.value)}>
        {r.sources.map(s=><option key={s} value={s}>{pricing(s)}</option>)}</select></label>}
      <button type="button" onClick={r.resetFilters}><RotateCcw size={14}/>Reset</button>
    </div>
    {capacity !== undefined && <div className="sr-capacity">{n(capacity)} / 2,000 stored records · pilot capacity</div>}
    {!r.valid && <p role="alert">Choose a start and end date in order, ending today or earlier.</p>}
  </div>
}

function Spark({values}:{values:(number|null)[]}) {
  const max = Math.max(0,...values.map(v=>v??0))
  const points = values.map((v,i)=>v===null ? null : [2+96*i/Math.max(1,values.length-1),32-29*v/(max || 1)])
  return <svg aria-hidden="true" viewBox="0 0 100 36" width="100" height="36" fill="none">
    <path d={points.map((p,i)=>p ? (points[i-1] ? 'L':'M') + p.join(' ') : '').join(' ')} stroke="currentColor" strokeWidth="2" strokeLinejoin="round"/>
    {points.map((p,i)=>p && (!points[i+1] || !points[i-1]) ? <circle key={i} cx={p[0]} cy={p[1]} r="2" fill="currentColor"/> : null)}
  </svg>
}
function delta(current:number|null, old:number|null, cache:boolean) {
  if (old===null || current===null || (!cache && !old)) return 'No baseline'
  const diff = cache ? current-old : 100*(current-old)/old
  return (diff>0?'+':'') + diff.toFixed(1) + (cache?' pp':'%')
}
type Bins = ReturnType<typeof timeline>
function Summary({report:r,stats,bins}:Props & {stats:Stats;bins:Bins}) {
  const [detail,setDetail] = useState<string>()
  const prev = summarize(r.previous,r.price)
  const explanations: Record<string,string> = {
    tokens: (stats.tokens===null?'No token counts.':n(stats.tokens)+' recorded tokens. Input counts include cached tokens.'),
    spend: stats.priced ? exact(stats.cost)+' '+r.currency+' across '+n(stats.priced)+' priced requests. '+pricing(r.price)+'.' : 'No matching prices were recorded.',
    count: n(stats.count)+' requests across '+new Set(r.rows.map(x=>modelID(x.event))).size+' models. Each report represents one request.',
    cache: 'Cache reads divided by input tokens for the '+n(stats.cacheSamples)+' requests with cache data. Changes are in percentage points.'
  }
  const items = [
    ['tokens','Total tokens',stats.tokens===null?'—':short(stats.tokens),stats.complete],
    ['spend','Total cost',money(stats.spend,r.currency),stats.priced],
    ['count','Requests',n(stats.count),stats.count],
    ['cache','Cache reuse',pct(stats.cache),stats.cacheSamples]
  ] as const
  return <div className="sr-summary">
    {items.map(([field,label,value,coverage])=>{
      const base = field==='spend'?prev.priced:field==='cache'?prev.cacheSamples:field==='tokens'?prev.complete:prev.count
      const comparable = prev.count && base===prev.count && coverage===stats.count
      return <div key={field}>
        <button aria-expanded={detail===field} onClick={()=>setDetail(detail===field?undefined:field)}>{label}<ChevronDown size={14}/></button>
        <div><strong title={field==='tokens' && stats.tokens!==null ? n(stats.tokens) : value}>{value}</strong>
          <Spark values={bins.map(b=>b.count?b[field]:null)}/></div>
        <small>{coverage < stats.count ? n(coverage)+' of '+n(stats.count)+(field==='spend'?' priced':field==='cache'?' reported':' complete') : r.period==='all'?'All recorded dates':
          comparable ? delta(stats[field],prev[field],field==='cache')+' vs prior '+(r.end-r.start+1)+'d' : 'No prior comparison'}</small>
      </div>
    })}
    {detail && <p>{explanations[detail]}</p>}
  </div>
}

function Consumption({report:r,bins,stats}:Props & {bins:Bins;stats:Stats}) {
  const [hover,setHover] = useState<number>()
  const [compare,setCompare] = useState(false)
  const metric = r.metric==='tokens'?'tokens':'spend'
  const format = (v:number|null) => v===null?'—':metric==='tokens'?n(v):money(v,r.currency)
  const series = [...group(r.rows,x=>modelID(x.event))].map(([id,rows])=>({
    id, name:rows[0].event.model, provider:rows[0].event.provider, value:summarize(rows,r.price)[metric]
  })).sort((a,b)=>(b.value??-1)-(a.value??-1))
  const legend = series.length>7 ? [...series.slice(0,6),{id:'other',name:'Other models',provider:'',value:0}] : series
  const visible = new Set(legend.map(l=>l.id))
  const segments = bins.map(bin=>{
    const groups = group(bin.entries,x=>visible.has(modelID(x.event))?modelID(x.event):'other')
    return legend.map(({id})=>summarize(groups.get(id)??[],r.price)[metric])
  })
  const prior = r.previous.length ? timeline(r.previous,r.price,r.start-(r.end-r.start+1),r.start-1) : []
  const overlay = compare && prior.some(b=>b[metric]!==null)
  const peak = Math.max(...bins.map(b=>b[metric]??0),...(overlay?prior.map(b=>b[metric]??0):[0]))
  const step = Math.pow(10,Math.floor(Math.log10(peak||1)))
  const max = Math.ceil((peak||1)/step)*step
  const label = (b:Bins[number]) => b.from===b.to ? dayLabel(b.from) : dayLabel(b.from)+' – '+dayLabel(b.to)
  const idx = hover!==undefined && bins[hover] ? hover : Math.max(0,bins.map(b=>b.count>0).lastIndexOf(true))
  const active = bins[idx]
  const dateText = (i:number) => label(bins[i])+' · '+(bins[i].count ? bins[i][metric]===null?'No '+(metric==='tokens'?'counts':'price'):format(bins[i][metric])+(metric==='tokens'?' tokens':''):'No reports')
  const scroller = useRef<HTMLDivElement>(null)
  useEffect(()=>{
    const el=scroller.current
    if(!el) return
    const showLatest=()=>{el.scrollLeft=el.scrollWidth}
    showLatest()
    const observer=new ResizeObserver(showLatest)
    observer.observe(el)
    return ()=>observer.disconnect()
  },[r.start,r.end,metric])
  const daily = bins[0].from===bins[0].to
  return <section className="sr-trend">
    <div className="sr-head"><h2>{daily?'Daily consumption':'Consumption by date'}</h2>
      <div className="sr-controls">
        {prior.some(b=>b[metric]!==null) && <label><input type="checkbox" checked={compare} onChange={e=>setCompare(e.target.checked)}/>Previous {r.end-r.start+1} days</label>}
        <div className="sr-switch" role="group" aria-label="Chart metric">{(['tokens','price'] as const).map(m=>
          <button key={m} aria-pressed={m===r.metric} onClick={()=>r.setMetric(m)}>{m==='tokens'?'Tokens':'Price'}</button>)}</div>
      </div>
    </div>
    <div className="sr-legend">{legend.map((l,i)=><button key={l.id} title={l.id==='other'?'Use the Model filter to inspect remaining models':l.provider+' · '+l.name} disabled={l.id==='other'}
      onClick={()=>r.setModel(r.model===l.id?'':l.id)}><i style={{background:colors[i]}}/><span>{l.name}{series.some(x=>x.id!==l.id && x.name===l.name)?' · '+l.provider:''}</span></button>)}
      {r.model && <button onClick={()=>r.setModel('')}>Show all models</button>}
    </div>
    {stats[metric]!==null ? <>
      <div className="sr-chart">
        <div className="sr-axis" aria-hidden="true">{[4,3,2,1,0].map(t=>
          <span key={t}>{metric==='tokens'?compact.format(max*t/4):money(max*t/4,r.currency)}</span>)}</div>
        <div className="sr-plot-scroll" ref={scroller}>
        <div className="sr-plot" style={{minWidth:bins.length*14}}>
          {[0,1,2,3,4].map(t=><div key={t} className="sr-gridline" style={{bottom:t*25+'%'}}/>)}
          <div className="sr-bars">
            {bins.map((b,i)=><button key={b.from} tabIndex={i===idx?0:-1} className={idx===i?'sr-active':''} aria-label={dateText(i)}
              onPointerEnter={()=>setHover(i)} onFocus={()=>setHover(i)} onClick={()=>setHover(i)}
              onKeyDown={e=>{if (e.key==='ArrowRight'||e.key==='ArrowLeft') {
                const target=e.key==='ArrowRight'?e.currentTarget.nextElementSibling:e.currentTarget.previousElementSibling
                if(target instanceof HTMLButtonElement) target.focus()
              }}}>
              {segments[i].map((v,j)=>v ? <span key={j} style={{height:100*v/max+'%',background:colors[j]}}/>:null)}
              {b.count>0 && !b[metric] && <b>{b[metric]===null?'?':'0'}</b>}
              {i % Math.ceil(bins.length/Math.min(7,Math.max(2,bins.length/4)))===0 && <small>{dayLabel(b.from)}</small>}
            </button>)}
            {overlay && <svg viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true">
              {prior.map((b,i)=>{
                const v=b[metric], prev=prior[i-1]?.[metric], dx=1000/bins.length, x=(i+.5)*dx
                if(v===null)return null
                const y=200-200*v/max
                return <g key={i}>{prev!=null && <line x1={x-dx} y1={200-200*prev/max} x2={x} y2={y} stroke="#392959" strokeDasharray="5 3" strokeWidth="2"/>}<circle cx={x} cy={y} r="3" fill="#392959"/></g>
              })}
            </svg>}
          </div>
        </div>
        </div>
      </div>
      <div className="sr-inspect" aria-live="polite"><strong>{dateText(idx)}</strong>
        {segments[idx].map((v,j)=>v!==null && <span key={j}><i style={{background:colors[j]}}/>{legend[j].name} {format(v)}</span>)}
        {overlay && <span>Prior · {label(prior[idx])} · {format(prior[idx][metric])}</span>}
      </div>
      <small>{n(active.count)} {active.count===1?'request':'requests'} · {metric==='tokens'?'Input includes cached tokens.':pricing(r.price)}
      {overlay?' Dashed line shows the previous period.':''} Gaps indicate no reports.</small>
    </> : <p>No {metric==='tokens'?'token counts':'prices'} recorded for this selection.</p>}
    {metric==='spend' && !!stats.priced && <p className="sr-price">{exact(stats.cost)} {r.currency} across {stats.priced} priced {stats.priced===1?'event':'events'}</p>}
  </section>
}

function Composition({stats:s}:{stats:Stats}) {
  const slices = [
    ['Uncached input',s.fresh],['Cache reads',s.read],['Cache writes',s.write],['Output',s.output],['Unclassified input',s.unresolved]
  ] as const
  let start = 0
  return <section>
    <h2>Token composition</h2>
    <div className="sr-composition">
      <div className="sr-donut">
        <svg viewBox="0 0 120 120" aria-hidden="true">
          <circle r="50" cx="60" cy="60" fill="none" stroke="#e4eae1" strokeWidth="15"/>
          {slices.map(([name,value],i)=>{
            if (!s.tokens || !value) return null
            const size = value/s.tokens*100, offset = start
            start+=size
            return <circle key={name} r="50" cx="60" cy="60" fill="none" pathLength="100" stroke={colors[i]} strokeWidth="15" transform="rotate(-90 60 60)" strokeDasharray={String(size)+' 100'} strokeDashoffset={-offset}/>
          })}
        </svg>
        <div><strong>{s.tokens===null?'—':short(s.tokens)}</strong><small>tokens</small></div>
      </div>
      <dl>{slices.map(([name,value],i)=>i===4&&!value?null:<div key={name}><dt><i style={{background:colors[i]}}/>{name}</dt>
        <dd title={n(value)}>{s.tokens && value ? pct(100*value/s.tokens) : value===0 && !s.unresolved && s.complete===s.count && s.tokens?'0%':'—'}</dd></div>)}</dl>
    </div>
    <small>{n(s.input)} known input · {n(s.output)} known output{s.unresolved?' · Some cache details are missing.':''}</small>
  </section>
}
function Forecast({report:r}:Props) {
  const now = new Date()
  const {stats,daily,projected} = forecast(r.scoped,r.price,now)
  const budget = Number(r.budget)
  const valid = Number.isFinite(budget) && budget>0
  const max = Math.max(valid?budget:0,projected??0,stats.spend??0,0.000001)
  return <section className="sr-forecast">
    <div className="sr-head"><h2>Monthly forecast</h2><small>{now.toLocaleString('en-US',{month:'long',year:'numeric'})}</small></div>
    <div className="sr-numbers"><div><small>Month to date</small><strong>{money(stats.spend,r.currency)}</strong></div>
      <div><small>Projected total</small><strong>{money(projected,r.currency)}</strong></div></div>
    <div className="sr-gauge" aria-hidden="true">
      {projected!==null && <div style={{width:100*projected/max+'%'}}/>}
      {stats.spend!==null && <div style={{width:100*stats.spend/max+'%'}}/>}
      {valid && <i style={{left:100*budget/max+'%'}}/>}
    </div>
    <label>Monthly budget ({r.currency})<input type="number" placeholder="Optional" min="0.01" step="0.01" value={r.budget} onChange={e=>r.setBudget(e.target.value)}/></label>
    {r.budget&&!valid && <small>Enter a positive budget.</small>}
    {valid && projected!==null && <p>{money(Math.abs(budget-projected),r.currency)} {projected>budget?'over':'under'} budget at this pace.</p>}
    <small>{daily===null?'Forecast needs 7 full days, 3 active days and prices for every request.':money(daily,r.currency)+' per full calendar day.'} {stats.priced}/{stats.count} requests priced this month. Budget resets on lock or reload.</small>
  </section>
}

function Calendar({report:r}:Props) {
  const {first,days,longest,mostActive,peak} = activity(r.scoped,r.end)
  const offset = (new Date(iso(first)).getUTCDay()+6)%7
  const [picked,setPicked] = useState<number>()
  const scroll = useRef<HTMLDivElement>(null)
  useEffect(()=>{
    const el=scroll.current
    if(!el) return
    const latest=()=>{ el.scrollLeft=el.scrollWidth }
    const observer=new ResizeObserver(latest)
    observer.observe(el)
    latest()
    return ()=>observer.disconnect()
  },[r.end])
  const selected = picked!==undefined && picked>=first && picked<=r.end ? picked : r.end
  const detail = (day:number) => {
    const data = summarize(days.get(day)??[],r.price)
    return iso(day)+' · '+(data.count ? n(data.count)+(data.count===1?' request':' requests')+' · '+(data.tokens===null?'No counts':n(data.tokens)+' tokens') : 'No reports')
  }
  const weeks = Math.ceil((365+offset)/7)
  return <section className="sr-calendar">
    <div className="sr-head"><h2>Activity</h2><small>Requests · 365 days ending {iso(r.end)}</small></div>
    <div className="sr-calendar-scroll" ref={scroll}>
      <div className="sr-weeks" style={{gridTemplateColumns:'28px repeat('+weeks+',1fr)'}}>
        {['Mon','Wed','Fri','Sun'].map((name,i)=><small key={name} style={{gridColumn:1,gridRow:i*2+2}}>{name}</small>)}
        {Array.from({length:365},(_,i)=>{
          const day = first+i, d = new Date(iso(day)), col = Math.floor((i+offset)/7)+2
          const count = days.get(day)?.length??0
          return <div className="sr-cell" key={day} style={{gridColumn:col,gridRow:2+(i+offset)%7}}>
            {d.getUTCDate()===1 && col<=weeks-1 && <small style={{top:'calc(-'+((i+offset)%7)+' * (100% + 4px) - 23px)'}}>{d.toLocaleString('en-US',{month:'short',timeZone:'UTC'})}</small>}
            <button aria-label={detail(day)} title={detail(day)} tabIndex={day===selected?0:-1}
              data-level={count? Math.ceil(4*count/peak):0}
              onPointerEnter={()=>setPicked(day)} onFocus={()=>setPicked(day)} onClick={()=>setPicked(day)}
              onKeyDown={e=>{
                const diff:Record<string,number>={ArrowRight:7,ArrowLeft:-7,ArrowDown:1,ArrowUp:-1}
                if(diff[e.key]) { e.preventDefault(); scroll.current?.querySelectorAll('button')[i+diff[e.key]]?.focus() }
              }}/>
          </div>
        })}
      </div>
    </div>
    <div className="sr-head"><small aria-live="polite">{detail(selected)}</small><small className="sr-scale">Less {[0,1,2,3,4].map(k=><i key={k} data-level={k}/>)} More</small></div>
    <div className="sr-highlights">
      <span><strong>{days.size}</strong> active days</span><span><strong>{longest}d</strong> longest streak</span>
      <span><strong>{peak?dayLabel(mostActive):'—'}</strong> busiest day</span><span><strong>{days.size?([...days.values()].reduce((sum,list)=>sum+list.length,0)/days.size).toFixed(1):'—'}</strong> requests per active day</span>
    </div>
  </section>
}

const columns = [['name','Model'],['tokens','Tokens'],['spend','Cost'],['count','Requests'],['average','Cost / request'],['cache','Cache reuse']] as const
type Sort = typeof columns[number][0]
function Models({report:r}:Props) {
  const [sort,setSort] = useState<Sort>()
  const [ascending,setAscending] = useState(false)
  const field = sort ?? (r.metric==='tokens'?'tokens':'spend')
  const models = [...group(r.rows,x=>modelID(x.event))].map(([id,rows])=>({
    id, name:rows[0].event.model, provider:rows[0].event.provider, ...summarize(rows,r.price)
  })).sort((a,b)=>{
    const left=a[field], right=b[field]
    if(left===null || right===null) return Number(left===null)-Number(right===null)
    const diff = typeof left==='string'?left.localeCompare(String(right)):left-Number(right)
    return ascending ? diff : -diff
  })
  const highest = Math.max(1,...models.map(m=>m.tokens??0))
  return <section className="sr-models">
    <div className="sr-head"><h2>Model comparison</h2><small>{pricing(r.price)}</small></div>
    <div className="sr-table" role="region" aria-label="Sortable model totals" tabIndex={0}>
      <table><thead><tr>{columns.map(([key,title])=><th key={key} scope="col" aria-sort={key===field?(ascending?'ascending':'descending'):'none'}>
        <button onClick={()=>{setAscending(key===field?!ascending:key==='name');setSort(key)}}>{title}
          {key!==field?<ArrowUpDown size={13}/>:ascending?<ArrowUp size={13}/>:<ArrowDown size={13}/>}</button>
      </th>)}</tr></thead><tbody>
        {models.map(m=><tr key={m.id}>
          <td><strong>{m.name}</strong><small>{m.provider}</small></td>
          <td>{m.tokens===null?'—':n(m.tokens)}<div className="sr-meter"><span style={{width:100*(m.tokens??0)/highest+'%'}}/></div>
            {m.complete<m.count && <small>{m.count-m.complete} incomplete</small>}</td>
          <td>{money(m.spend,r.currency)}{m.priced<m.count && <small>{m.priced}/{m.count} priced</small>}</td>
          <td>{n(m.count)}</td><td>{money(m.average,r.currency)}</td>
          <td>{pct(m.cache)}{m.cacheSamples<m.count && <small>{m.cacheSamples}/{m.count} reported</small>}</td>
        </tr>)}
      </tbody></table>
    </div>
    <small>Cost per request uses priced requests only. Cache reuse is the share of input tokens read from cache where reported.</small>
  </section>
}

export default function Analytics({report:r}:Props) {
  const stats = summarize(r.rows,r.price)
  const bins = timeline(r.rows,r.price,r.start,r.end)
  return <div className="sr-report">
    <Summary report={r} stats={stats} bins={bins}/>
    <Consumption key={JSON.stringify([r.start,r.end,r.model,r.tool,r.session])} report={r} bins={bins} stats={stats}/>
    <div className="sr-pair"><Composition stats={stats}/><Forecast report={r}/></div>
    <Calendar report={r}/>
    <Models report={r}/>
  </div>
}
