import SurStorXLink from '../components/SurStorXLink'
import { useEffect } from 'react'
import { Link } from 'react-router'
import { ArrowDown, ArrowRight, ArrowUpRight, Github, LogIn, Plus, ShieldCheck } from 'lucide-react'
import './dashboard-home.css'
import UsagePreview from '../components/HomeUsagePreview'
import HomeConnectionTabs from '../components/HomeConnectionTabs'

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
        ['Why does Kimi show tokens but no price?', 'Kimi can report token counts without a dollar amount. If your tool leaves out the cost, SurStor estimates it using the model’s API rates for input, output and cached tokens. This estimate can differ from your Kimi Code subscription bill. If the model name is too general, like kimi-for-coding, or the rate is unavailable for that date, SurStor leaves the cost unpriced.'],
        ['Can I use it with a local model?', 'Yes, if your local runtime or integration can report usage in the supported event format. SurStor does not infer token counts or electricity costs from running a model.'],
      ].map(([question, answer]) => <details key={question}><summary>{question}<Plus size={18} aria-hidden="true" /></summary><p>{answer}</p></details>)}</div></section>
      <section className="dh-final"><div className="dh-wrap"><h2>Know your usage.<br /><span>Choose your next move.</span></h2><div><Link className="dh-button dh-button-light" to="/dashboard/personal">Open dashboard <ArrowUpRight size={19} /></Link><Link className="dh-text-link" to="/dashboard">Explore with sample data <ArrowRight size={17} /></Link></div></div></section>
    </main><footer className="dh-footer dh-wrap"><Link to="/" className="dh-brand"><img src="/surstor-logo-transparent.png" width="32" height="32" alt="" />SurStor</Link><p>Your AI usage, in perspective.</p><nav aria-label="Footer navigation"><a href="https://github.com/Sebpereira33/SurStor_Website" target="_blank" rel="noopener noreferrer"><Github size={16} /> GitHub <span className="dh-sr-only">(opens in a new tab)</span></a><SurStorXLink /><a href="mailto:contact@surstor.net">Contact</a><Link to="/local-memory">Local memory <ArrowUpRight size={14} /></Link></nav></footer>
  </div>
}
