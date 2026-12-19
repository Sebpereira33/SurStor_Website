import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, RotateCcw } from 'lucide-react'
import { Link } from 'react-router'
import { useSample } from '../analytics/sample'
import { dayLabel, dateOf, group, summarize, timeline, type Row } from '../analytics/stats'

const names: Record<string, string> = {
  'claude-sonnet-4-6': 'Claude Sonnet 4.6', 'gpt-5.4': 'GPT-5.4',
  'gemini-3.1-flash-lite': 'Gemini 3.1 Flash-Lite', 'claude-haiku-4-5': 'Claude Haiku 4.5',
}
const number = new Intl.NumberFormat('en-US')
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const price = 'USD:estimated'

// One cumulative series per model. The chart and the counters share the same clock.
function series(rows: Row[], start: number, end: number, cost: boolean) {
  let value = 0, output = 0, requests = 0
  const points = [{value, output, requests}]
  for (const day of timeline(rows, price, start, end)) {
    value += cost ? Number(day.cost) : day.tokens ?? 0
    output += day.output
    requests += cost ? day.priced : day.count
    points.push({value, output, requests})
  }
  return points
}

function interpolate(points: ReturnType<typeof series>, cursor: number) {
  const a = points[Math.floor(cursor)], b = points[Math.ceil(cursor)]
  const t = cursor % 1
  return {
    value: a.value + (b.value - a.value) * t,
    output: a.output + (b.output - a.output) * t,
    requests: Math.round(a.requests + (b.requests - a.requests) * t),
  }
}

function usePlayback(days: number, cost: boolean) {
  const panel = useRef<HTMLDivElement>(null)
  const [run, setRun] = useState(0)
  const [position, setPosition] = useState(0)
  const stop = useRef(() => {})
  const started = useRef(false)
  useEffect(() => {
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0
    let observer: IntersectionObserver | undefined
    const cancel = () => {
      observer?.disconnect()
      cancelAnimationFrame(frame)
    }
    stop.current = cancel
    const finish = () => {
      cancel()
      setPosition(days)
    }
    const play = () => {
      observer?.disconnect()
      const duration = started.current ? 1250 : 2100
      started.current = true
      const start = performance.now()
      const tick = (now: number) => {
        const t = Math.max(0, Math.min((now - start) / duration, 1))
        setPosition(t * days)
        if (t < 1) frame = requestAnimationFrame(tick)
      }
      frame = requestAnimationFrame(tick)
    }
    if (motion.matches) finish()
    else if (started.current || !window.IntersectionObserver) play()
    else {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) play()
      }, { threshold: 0.35 })
      observer.observe(panel.current!)
    }
    motion.addEventListener('change', finish)
    return () => {
      cancel()
      motion.removeEventListener('change', finish)
    }
  }, [run, days, cost])
  return {
    panel, cursor: Math.min(position, days),
    replay: () => setRun(n => n + 1),
    seek: (day: number) => { stop.current(); setPosition(day) },
  }
}

function Breakdown({ days, cost, rows, checked }: { days: number; cost: boolean; rows: Row[]; checked: string }) {
  const {panel, cursor, replay, seek} = usePlayback(days, cost)
  const {start, end, total, models, peak, priced, count, path} = useMemo(() => {
    const end = dateOf(rows[0]), start = end - days + 1
    const selected = rows.filter(row => dateOf(row) >= start)
    const total = series(selected, start, end, cost)
    const {priced, count} = summarize(selected, price)
    const models = [...group(selected, row => row.event.model)].map(([id, items]) => ({
      id, tool: items[0].event.integration, points: series(items, start, end, cost),
    }))
    const peak = Math.max(1, ...models.map(m => m.points[days].value))
    // The slider starts at the end of day one. Point zero is only for the count-up.
    const path = total.slice(1).map((point,i) => (i ? 'L' : 'M') + (i*600/(days-1)) + ',' +
      (100 - 100*point.value/Math.max(1,total[days].value))).join(' ')
    return {start, end, total, models, peak, priced, count, path}
  }, [rows, days, cost])
  const current = interpolate(total, cursor)
  const format = (value: number) => cost ? usd.format(value / 1e6) : number.format(Math.round(value))
  const through = Math.max(1, Math.ceil(cursor))
  const date = dayLabel(start + through - 1)
  const x = Math.max(0, cursor - 1) * 100 / (days - 1)
  const y = 100 - 100 * (cursor < 1 ? total[1].value : current.value) / Math.max(1, total[days].value)
  const label = cost ? 'Estimated cost' : 'Total tokens'
  const missing = cost && !priced
  return <>
    <div className="dh-playback" ref={panel}>
      <div className="dh-tally">
        <div>{label}<button type="button" onClick={replay} aria-label="Replay usage animation" title="Replay usage animation"><RotateCcw size={15}/></button></div>
        <strong aria-hidden="true">{missing ? 'Unpriced' : format(current.value)}</strong>
        <span className="dh-sr-only">{missing ? 'Unpriced' : format(total[days].value)} for the full period</span>
        <small aria-hidden="true">{current.requests} {cost ? 'priced ' : ''}{current.requests === 1 ? 'request' : 'requests'} · Through {date}</small>
      </div>
      <div className="dh-trend">
        <div className="dh-plot">
          <svg aria-hidden="true" viewBox="0 0 600 100" preserveAspectRatio="none">
            <path d="M0 0H600 M0 50H600 M0 100H600" stroke="#bbcbb3" strokeDasharray="3 4" vectorEffect="non-scaling-stroke"/>
            <path d={path} fill="none" stroke="#99ad91" strokeWidth="2" vectorEffect="non-scaling-stroke"/>
            <g style={{clipPath: 'inset(0 '+(100-x)+'% 0 0)'}}>
              <path d={path+' L600 100 H0 Z'} fill="#c5df91" opacity=".58"/>
              <path d={path} stroke="#20543e" fill="none" strokeWidth="3" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>
            </g>
          </svg>
          <i aria-hidden="true" style={{ left: x+'%', top: y+'%' }}/>
          <input type="range" aria-label="Explore cumulative usage by day" min="1" max={days} value={through}
            aria-valuetext={date+', '+(missing ? 'Unpriced' : format(total[through].value)+(cost ? ' estimated' : ' tokens'))}
            onPointerDown={e=>seek(Number(e.currentTarget.value))}
            onChange={e=>seek(Number(e.target.value))}/>
        </div>
        <div className="dh-axis"><span>{dayLabel(start)}</span><span>Drag to explore</span><span>{dayLabel(end)}</span></div>
      </div>
    </div>
    <div className="dh-chart">
      <div className="dh-chart-head"><span>Model / reporting tool</span><span>{cost ? 'Estimated cost · USD' : 'Input + output tokens'}</span><span>{cost ? 'Cost' : 'Tokens'}</span></div>
      {models.map(({id,tool,points}) => {
        const {value, output} = interpolate(points, cursor)
        const unpriced = cost && !points[days].requests
        return <div className="dh-chart-row" key={id}>
          <div className="dh-model"><strong>{names[id] ?? id}</strong><span>{tool}</span></div>
          <div className="dh-bar-track" aria-hidden="true">
            {unpriced ? <span className="dh-unreported">No matching rate</span> :
              <div className="dh-bar dh-fern" style={{width: value * 100 / peak+'%'}}>
                {!cost && <span style={{width: output * 100 / Math.max(1,value)+'%'}}/>}
              </div>}
          </div>
          <div className="dh-chart-value">
            <span aria-hidden="true">{unpriced ? 'Unpriced' : format(value)}</span>
            <span className="dh-sr-only">{unpriced ? 'Unpriced' : format(points[through].value)}
              {!cost && ' tokens, including '+number.format(points[through].output)+' output tokens'}</span>
          </div>
        </div>
      })}
    </div>
    <div className="dh-chart-foot">
      {cost ? <span>{priced === count ? 'Estimated from standard USD rates' : (count-priced)+' unpriced requests excluded'}</span> :
        <span className="dh-legend"><span><i/> Input</span><span><i/> Output</span></span>}
      <span>{cost ? 'Rates checked '+checked+' UTC · Your bill may differ.' : 'Switch to cost to compare the same requests in USD.'}</span>
    </div>
  </>
}

export default function UsagePreview() {
  const {priced, catalog} = useSample(30)
  const [cost, setCost] = useState(false)
  const [days, setDays] = useState(30)
  return <section className="dh-preview" aria-labelledby="preview-heading">
    <div className="dh-preview-heading">
      <div><h2 id="preview-heading">A clearer view of your AI.</h2><p>Interactive example · fictional usage</p></div>
      <Link to="/dashboard">Explore sample dashboard <ArrowUpRight size={17}/></Link>
    </div>
    <div className="dh-preview-toolbar">
      <div className="dh-segment" role="group" aria-label="Compare by">
        <button type="button" aria-pressed={!cost} onClick={()=>setCost(false)}>Tokens</button>
        <button type="button" aria-pressed={cost} onClick={()=>setCost(true)}>Cost</button>
      </div>
      <label><span className="dh-sr-only">Example period</span>
        <select value={days} onChange={event=>setDays(Number(event.target.value))}>
          <option value="30">Last 30 days</option><option value="7">Last 7 days</option>
        </select>
      </label>
    </div>
    <Breakdown days={days} cost={cost} rows={priced} checked={catalog.checked}/>
  </section>
}
