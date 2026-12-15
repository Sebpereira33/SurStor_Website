import { useCatalog } from '../analytics/Catalog'
import { estimate } from '../analytics/pricing'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { ArrowDown, ArrowRight, ArrowUpRight, Github, LogIn, Plus, ShieldCheck } from 'lucide-react'
import './dashboard-home.css'
import HomeUsageValue from '../components/HomeUsageValue'
import HomeConnectionTabs from '../components/HomeConnectionTabs'

const models = [
  { name: 'Claude Sonnet 4.6', provider: 'anthropic', model: 'claude-sonnet-4-6', tool: 'Claude Code', input: 184000, output: 42000, color: 'fern' },
  { name: 'GPT-5.4', provider: 'openai', model: 'gpt-5.4', tool: 'Custom agent', input: 122000, output: 31000, color: 'sage' },
  { name: 'Local model', provider: 'local', model: 'unknown', tool: 'Custom integration', input: 96000, output: 24000, color: 'olive' },
]
const compact = (value: number) => new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(value)

function UsagePreview() {
  const [metric, setMetric] = useState<'tokens' | 'cost'>('tokens')
  const [period, setPeriod] = useState('30')
  const factor = period === '30' ? 1 : 0.25
  const isCost = metric === 'cost'
  const catalog = useCatalog()
  const examples = models.map(row=>{
    const cost = estimate({ provider:row.provider, model:row.model, integration:row.tool, occurred_at:'',
      input_tokens:row.input, output_tokens:row.output, cache_read_tokens:0, cache_write_tokens:0, cost:null }, catalog, true)
    return { ...row, cost:cost ? Number(cost.amount) : null }
  })
  const maxCost = Math.max(0.000001,...examples.map(row=>row.cost??0))
  return <section className="dh-preview" aria-labelledby="preview-heading">
    <div className="dh-preview-heading"><div><h2 id="preview-heading">A clearer view of your AI.</h2><p>Interactive example · fictional usage</p></div><Link to="/dashboard">Explore sample dashboard <ArrowUpRight size={17} /></Link></div>
    <div className="dh-preview-toolbar"><div className="dh-segment" role="group" aria-label="Compare by"><button type="button" aria-pressed={!isCost} onClick={() => setMetric('tokens')}>Tokens</button><button type="button" aria-pressed={isCost} onClick={() => setMetric('cost')}>Cost</button></div><label><span className="dh-sr-only">Example period</span><select value={period} onChange={event => setPeriod(event.target.value)}><option value="30">Last 30 days</option><option value="7">Last 7 days</option></select></label></div>
    <div className="dh-chart" aria-live="polite" aria-atomic="true"><div className="dh-chart-head"><span>Model / reporting tool</span><span>{isCost ? 'Estimated cost · USD' : 'Input + output tokens'}</span><span>{isCost ? 'Cost' : 'Total'}</span></div>{examples.map(row => {
      const amount = isCost ? row.cost : row.input + row.output
      const width = amount === null ? 0 : isCost ? amount / maxCost * 100 : amount / 226000 * 100
      return <div className="dh-chart-row" key={row.name}><div className="dh-model"><strong>{row.name}</strong><span>{row.tool}</span></div><div className="dh-bar-track" aria-hidden="true">{amount !== null ? <div className={`dh-bar dh-${row.color}`} style={{ width: `${width * factor}%` }}>{!isCost && <span style={{ width: `${row.output / (row.input + row.output) * 100}%` }} />}</div> : <span className="dh-unreported">No matching rate</span>}</div><div className="dh-chart-value">{amount === null ? 'Unpriced' : <HomeUsageValue value={amount * factor} metric={metric} />}{!isCost && <span className="dh-sr-only"> tokens; {compact(row.input * factor)} input, {compact(row.output * factor)} output</span>}</div></div>
    })}</div>
    <div className="dh-chart-foot">{isCost ? <span>Estimates exclude unpriced models.</span> : <span className="dh-legend"><span><i /> Input</span><span><i /> Output</span></span>}<span>{isCost ? 'Standard API rates · '+catalog.checked+' UTC' : 'Switch to cost to see a different side of the same activity.'}</span></div>
  </section>
}

export default function DashboardHome() {
  useEffect(() => {
    const old = document.title
    document.title = 'SurStor — Understand your AI usage'
    if (window.location.hash === '#connect') document.getElementById('connect')?.scrollIntoView({ behavior: 'instant' })
    return () => { document.title = old }
  }, [])
  return <div className="dashboard-home" id="top">
    <a className="dh-skip" href="#main">Skip to content</a>
    <header className="dh-nav dh-wrap"><Link className="dh-brand" to="/" aria-label="SurStor home"><img src="/surstor-logo-transparent.png" width="36" height="36" alt="" />SurStor</Link><nav aria-label="Main navigation"><a className="dh-nav-secondary" href="#connect">How to connect</a><a className="dh-github" href="https://github.com/Sebpereira33/SurStor_Website" target="_blank" rel="noopener noreferrer" aria-label="SurStor Dashboard on GitHub (opens in a new tab)"><Github size={20} /></a><Link className="dh-button dh-button-small dh-sign-in" to="/sign-in">Sign in <LogIn size={16} aria-hidden="true" /></Link></nav></header>
    <main id="main">
      <section className="dh-hero dh-wrap"><h1>Your models.<br /><span>The whole picture.</span></h1><div className="dh-intro"><p>See where your AI tokens go.<br />Compare usage and costs across models in tools like Claude Code and Codex.</p><div className="dh-actions"><Link className="dh-button" to="/dashboard/personal">Open dashboard <ArrowUpRight size={19} /></Link><a className="dh-text-link" href="#preview">Take a look <ArrowDown size={17} /></a></div></div><div id="preview"><UsagePreview /></div></section>
      <section className="dh-story dh-wrap" aria-labelledby="story-heading"><div><h2 id="story-heading">Different models.<br />One place to <br /><em>make sense of them.</em></h2><p>Trying another model shouldn’t mean losing sight of your usage. Bring the activity your tools report into a shared view.</p></div><div className="dh-benefits"><article><ArrowUpRight size={24} aria-hidden="true" /><div><h3>See what you actually use.</h3><p>Compare input, output, and cache tokens. Compare models and filter by tool and time period to find what accounts for your activity.</p></div></article><article><span className="dh-benefit-mark" aria-hidden="true">$</span><div><h3>Put cost beside consumption.</h3><p>Switch from tokens to cost. Keep reported and estimated amounts distinct, with currencies separated and missing prices clearly marked.</p></div></article><article><ShieldCheck size={24} aria-hidden="true" /><div><h3>Keep the conversation yours.</h3><p>The usage integration reports counts and metadata. Your prompts, responses, file contents, and tool arguments stay out of those reports.</p></div></article></div></section>
      <section className="dh-connect" id="connect" aria-labelledby="connect-heading">
        <div className="dh-wrap">
          <div className="dh-section-intro">
            <h2 id="connect-heading">Connect your<br />AI harness.</h2>
            <p>An AI harness is the tool that runs your agent. SurStor uses the token counts it reports. SurStor can’t read your browser chats on ChatGPT, Claude or Gemini.</p>
          </div>
          <HomeConnectionTabs />
          <div className="dh-connect-bottom"><p>Create your workspace and save your recovery code before connecting a tool.</p><Link className="dh-button" to="/dashboard/personal">Open your workspace <ArrowRight size={18} /></Link></div>
        </div>
      </section>
      <section className="dh-faq dh-wrap"><h2>A little clarity <br />before you connect.</h2><div>{[
        ['Can I explore before creating an account?', 'Yes. The sample dashboard uses fictional activity, so you can try its filters and switch between token usage and cost before opening your own workspace.'],
        ['Can I track chats from a website?', 'SurStor can’t see activity in your browser tabs. For example, connecting Claude Code tracks its own requests and leaves chats on claude.ai out of your totals. If a tool exports measured usage, you can import it in SurStor’s usage file format.'],
        ['Where do the costs come from?', 'SurStor keeps costs supplied by your tool. When a cost is missing, your browser can estimate it from recorded token counts and standard API rates for that model and date. Reported costs, estimates and currencies stay separate. Subscription charges may differ.'],
        ['Can I use it with a local model?', 'Yes, if your local runtime or integration can report usage in the supported event format. SurStor does not infer token counts or electricity costs from running a model.'],
      ].map(([question, answer]) => <details key={question}><summary>{question}<Plus size={18} aria-hidden="true" /></summary><p>{answer}</p></details>)}</div></section>
      <section className="dh-final"><div className="dh-wrap"><h2>Know your usage.<br /><span>Choose your next move.</span></h2><div><Link className="dh-button dh-button-light" to="/dashboard/personal">Open dashboard <ArrowUpRight size={19} /></Link><Link className="dh-text-link" to="/dashboard">Explore with sample data <ArrowRight size={17} /></Link></div></div></section>
    </main><footer className="dh-footer dh-wrap"><Link to="/" className="dh-brand"><img src="/surstor-logo-transparent.png" width="32" height="32" alt="" />SurStor</Link><p>Your AI usage, in perspective.</p><nav aria-label="Footer navigation"><a href="https://github.com/Sebpereira33/SurStor_Website" target="_blank" rel="noopener noreferrer"><Github size={16} /> GitHub <span className="dh-sr-only">(opens in a new tab)</span></a><a href="mailto:contact@surstor.net">Contact</a><Link to="/local-memory">Local memory <ArrowUpRight size={14} /></Link></nav></footer>
  </div>
}
