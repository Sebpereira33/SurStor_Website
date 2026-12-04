import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { ArrowDown, ArrowRight, ArrowUpRight, Check, Github, Plus, ShieldCheck } from 'lucide-react'
import './dashboard-home.css'

const examples = [
  { name: 'Claude model', tool: 'Claude Code', input: 184000, output: 42000, cost: 2.46, color: 'fern' },
  { name: 'GPT model', tool: 'Custom agent', input: 122000, output: 31000, cost: 1.82, color: 'sage' },
  { name: 'Local model', tool: 'Custom integration', input: 96000, output: 24000, cost: null, color: 'olive' },
]
const compact = (value: number) => new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(value)

function UsagePreview() {
  const [metric, setMetric] = useState<'tokens' | 'cost'>('tokens')
  const [period, setPeriod] = useState('30')
  const factor = period === '30' ? 1 : 0.25
  const isCost = metric === 'cost'
  return <section className="dh-preview" aria-labelledby="preview-heading">
    <div className="dh-preview-heading"><div><h2 id="preview-heading">A clearer view of your AI.</h2><p>Interactive example · fictional usage</p></div><Link to="/dashboard">Explore sample dashboard <ArrowUpRight size={17} /></Link></div>
    <div className="dh-preview-toolbar"><div className="dh-segment" role="group" aria-label="Compare by"><button type="button" aria-pressed={!isCost} onClick={() => setMetric('tokens')}>Tokens</button><button type="button" aria-pressed={isCost} onClick={() => setMetric('cost')}>Cost</button></div><label><span className="dh-sr-only">Example period</span><select value={period} onChange={event => setPeriod(event.target.value)}><option value="30">Last 30 days</option><option value="7">Last 7 days</option></select></label></div>
    <div className="dh-chart" aria-live="polite" aria-atomic="true"><div className="dh-chart-head"><span>Model / reporting tool</span><span>{isCost ? 'Reported cost · USD' : 'Input + output tokens'}</span><span>{isCost ? 'Cost' : 'Total'}</span></div>{examples.map(row => {
      const amount = isCost ? row.cost : row.input + row.output
      const width = amount === null ? 0 : isCost ? amount / 2.46 * 100 : amount / 226000 * 100
      return <div className="dh-chart-row" key={row.name}><div className="dh-model"><strong>{row.name}</strong><span>{row.tool}</span></div><div className="dh-bar-track" aria-hidden="true">{amount !== null ? <div className={`dh-bar dh-${row.color}`} style={{ width: `${width * factor}%` }}>{!isCost && <span style={{ width: `${row.output / (row.input + row.output) * 100}%` }} />}</div> : <span className="dh-unreported">No cost supplied</span>}</div><div className="dh-chart-value">{amount === null ? 'Not reported' : isCost ? `$${(amount * factor).toFixed(2)}` : compact(amount * factor)}{!isCost && <span className="dh-sr-only"> tokens; {compact(row.input * factor)} input, {compact(row.output * factor)} output</span>}</div></div>
    })}</div>
    <div className="dh-chart-foot">{isCost ? <span>Missing cost stays unreported. It never becomes $0.</span> : <span className="dh-legend"><span><i /> Input</span><span><i /> Output</span></span>}<span>{isCost ? 'Example amounts, not model prices.' : 'Switch to cost to see a different side of the same activity.'}</span></div>
  </section>
}

export default function DashboardHome() {
  useEffect(() => { const old = document.title; document.title = 'SurStor — Understand your AI usage'; return () => { document.title = old } }, [])
  return <div className="dashboard-home" id="top">
    <a className="dh-skip" href="#main">Skip to content</a>
    <header className="dh-nav dh-wrap"><Link className="dh-brand" to="/" aria-label="SurStor home"><img src="/surstor-logo-transparent.png" width="36" height="36" alt="" />SurStor</Link><nav aria-label="Main navigation"><a className="dh-nav-secondary" href="#connect">How to connect</a><a className="dh-github" href="https://github.com/SurStor/SurStor_Dashboard" target="_blank" rel="noopener noreferrer" aria-label="SurStor Dashboard on GitHub (opens in a new tab)"><Github size={20} /></a><Link className="dh-button dh-button-small" to="/dashboard/personal">Open dashboard <ArrowUpRight size={16} /></Link></nav></header>
    <main id="main">
      <section className="dh-hero dh-wrap"><h1>Your models.<br /><span>The whole picture.</span></h1><div className="dh-intro"><p>See where your AI tokens go.<br />Compare usage and costs across the models and tools you connect, in one SurStor dashboard.</p><div className="dh-actions"><Link className="dh-button" to="/dashboard/personal">Open dashboard <ArrowUpRight size={19} /></Link><a className="dh-text-link" href="#preview">Take a look <ArrowDown size={17} /></a></div></div><div id="preview"><UsagePreview /></div></section>
      <section className="dh-story dh-wrap" aria-labelledby="story-heading"><div><h2 id="story-heading">Different models.<br />One place to <br /><em>make sense of them.</em></h2><p>Trying another model shouldn’t mean losing sight of your usage. Bring the activity your tools report into a shared view.</p></div><div className="dh-benefits"><article><ArrowUpRight size={24} aria-hidden="true" /><div><h3>See what you actually use.</h3><p>Compare input, output, and cache tokens. Filter by model, tool, and time period to find what accounts for your activity.</p></div></article><article><span className="dh-benefit-mark" aria-hidden="true">$</span><div><h3>Put cost beside consumption.</h3><p>Switch from tokens to cost. Keep reported and estimated amounts distinct, with currencies separated and missing prices clearly marked.</p></div></article><article><ShieldCheck size={24} aria-hidden="true" /><div><h3>Keep the conversation yours.</h3><p>The usage integration reports counts and metadata. Your prompts, responses, file contents, and tool arguments stay out of those reports.</p></div></article></div></section>
      <section className="dh-connect" id="connect"><div className="dh-wrap"><div className="dh-section-intro"><h2>From your workflow<br />to your dashboard.</h2><p>Connect once, then review the usage your integration sends. Choose the setup that matches how you work.</p></div><div className="dh-connection-list"><article><div><h3>Claude Code</h3><span className="dh-status"><Check size={14} /> Collector available</span></div><p>Install the bridge and Claude Code hook to report usage from completed requests.</p><Link to="/dashboard/personal">Set up Claude Code <ArrowUpRight size={17} /></Link></article><article><div><h3>Cursor & Claude Desktop</h3><span className="dh-status dh-status-muted">Host-supplied usage</span></div><p>Connect the MCP bridge. Your host or agent must supply actual usage counts; MCP alone does not collect them.</p><Link to="/dashboard/personal">Connect an MCP host <ArrowUpRight size={17} /></Link></article><article><div><h3>Your own agent</h3><span className="dh-status dh-status-muted">Direct reporting</span></div><p>Send usage events over HTTPS with a scoped upload token. Use the full event reference to map your counts.</p><a href="/downloads/event-contract.md">Read the event contract <ArrowUpRight size={17} /></a></article></div><div className="dh-connect-bottom"><p>Create your workspace, make an upload token, and follow the integration guide inside your dashboard.</p><Link className="dh-button" to="/dashboard/personal">Connect your first tool <ArrowRight size={18} /></Link></div></div></section>
      <section className="dh-faq dh-wrap"><h2>A little clarity <br />before you connect.</h2><div>{[
        ['Can I explore before creating an account?', 'Yes. The sample dashboard uses fictional activity, so you can try its filters and switch between token usage and cost before opening your own workspace.'],
        ['Does SurStor track every AI tool automatically?', 'Only connected reporting sources appear. Claude Code has a collector hook. Other MCP hosts need to supply usage counts, and custom agents can send events directly. Connecting MCP alone does not capture usage.'],
        ['Where do the costs come from?', 'Costs come from the events your integration reports. Provider-reported and estimated costs are labeled separately. SurStor does not turn missing costs into zero or combine different currencies into one total.'],
        ['Can I use it with a local model?', 'Yes, if your local runtime or integration can report usage in the supported event format. SurStor does not infer token counts or electricity costs from running a model.'],
      ].map(([question, answer]) => <details key={question}><summary>{question}<Plus size={18} aria-hidden="true" /></summary><p>{answer}</p></details>)}</div></section>
      <section className="dh-final"><div className="dh-wrap"><h2>Know your usage.<br /><span>Choose your next move.</span></h2><div><Link className="dh-button dh-button-light" to="/dashboard/personal">Open dashboard <ArrowUpRight size={19} /></Link><Link className="dh-text-link" to="/dashboard">Explore with sample data <ArrowRight size={17} /></Link></div></div></section>
    </main><footer className="dh-footer dh-wrap"><Link to="/" className="dh-brand"><img src="/surstor-logo-transparent.png" width="32" height="32" alt="" />SurStor</Link><p>Your AI usage, in perspective.</p><nav aria-label="Footer navigation"><a href="https://github.com/SurStor/SurStor_Dashboard" target="_blank" rel="noopener noreferrer"><Github size={16} /> GitHub <span className="dh-sr-only">(opens in a new tab)</span></a><a href="mailto:contact@surstor.net">Contact</a><Link to="/local-memory">Local memory <ArrowUpRight size={14} /></Link></nav></footer>
  </div>
}


