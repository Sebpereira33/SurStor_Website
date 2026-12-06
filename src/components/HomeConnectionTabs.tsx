import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { Link } from 'react-router'
import { ArrowUpRight, Check, Terminal, Code2, Monitor, Braces } from 'lucide-react'

const options = [
  {
    id: 'claude-code', name: 'Claude Code', icon: Terminal, status: 'Collector available', automatic: true,
    title: 'Let your completed requests do the reporting.',
    description: 'The Claude Code hook reads request usage from your local transcript and sends counts and metadata to SurStor.',
    steps: [
      ['Create an upload token', 'Open your workspace and make a named token for this device.'],
      ['Install the bridge and hook', 'Follow the dashboard guide to install the Python bridge, register MCP, and approve the Claude Code hook.'],
      ['Complete a request', 'Restart Claude Code from the configured shell, finish a request, then refresh your dashboard.'],
    ],
    note: 'Only supported, reported usage is collected. Prompt and response content is not uploaded.',
    action: 'Set up Claude Code',
  },
  {
    id: 'cursor', name: 'Cursor', icon: Code2, status: 'Host-supplied usage', automatic: false,
    title: 'Bring your editor’s reported usage into view.',
    description: 'Add the local SurStor MCP bridge to Cursor. Your agent or integration must supply actual per-request usage counts.',
    steps: [
      ['Create an upload token', 'Make a named token in your workspace and install the Python bridge.'],
      ['Add the MCP configuration', 'Use the Cursor configuration in the dashboard guide, then restart or reload MCP.'],
      ['Report actual counts', 'Have your integration call surstor_report_usage with real usage data, then refresh the dashboard.'],
    ],
    note: 'Connecting MCP alone does not collect Cursor usage. Automatic Cursor telemetry collection is not included.',
    action: 'See Cursor setup',
  },
  {
    id: 'claude-desktop', name: 'Claude Desktop', icon: Monitor, status: 'Host-supplied usage', automatic: false,
    title: 'Connect your desktop workflow to SurStor.',
    description: 'Register the local MCP bridge in Claude Desktop to make the reporting and connection-check tools available.',
    steps: [
      ['Prepare your connection', 'Create a named upload token in your workspace and install the Python bridge.'],
      ['Add the server configuration', 'Follow the dashboard’s Claude Desktop guide to update your local configuration, then restart the app.'],
      ['Supply usage to the reporting tool', 'Your tool or collector must provide actual counts. Refresh the dashboard after it reports an event.'],
    ],
    note: 'MCP does not expose every conversation’s token counts automatically. Reporting requires a source of real usage data.',
    action: 'See Claude Desktop setup',
  },
  {
    id: 'custom-agent', name: 'Custom agent', icon: Braces, status: 'Direct reporting', automatic: false,
    title: 'Send usage from the workflow you built.',
    description: 'Use HTTPS to report a completed model request with its model, tool, token counts, and optional cost.',
    steps: [
      ['Create a scoped upload token', 'Make a named token in your workspace and keep it in your agent’s secret settings.'],
      ['Map your usage fields', 'Follow the event contract for identifiers, cache counts, timestamps, and costs.'],
      ['Send and verify', 'Post one event per completed request using the HTTPS example in the dashboard, then refresh your usage.'],
    ],
    note: 'Keep the same event ID when retrying a request. Missing token counts or costs must not be invented.',
    action: 'See HTTPS setup',
  },
]

export default function HomeConnectionTabs() {
  const [active, setActive] = useState(0)
  const tabs = useRef<(HTMLButtonElement | null)[]>([])
  const id = useId()
  const selected = options[active]

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number
    if (event.key === 'ArrowRight') next = (index + 1) % options.length
    else if (event.key === 'ArrowLeft') next = (index + options.length - 1) % options.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = options.length - 1
    else return
    event.preventDefault()
    setActive(next)
    tabs.current[next]?.focus()
  }

  return <div className="dh-tool-picker">
    <div className="dh-tool-tabs" role="tablist" aria-label="Choose your reporting tool">
      {options.map((option, index) => <button
        key={option.id} type="button" role="tab" id={`${id}-tab-${option.id}`}
        aria-selected={active === index} aria-controls={`${id}-panel-${option.id}`} tabIndex={active === index ? 0 : -1}
        ref={element => { tabs.current[index] = element }}
        onClick={() => setActive(index)} onKeyDown={event => onKeyDown(event, index)}
      ><option.icon size={18} aria-hidden="true" />{option.name}</button>)}
    </div>
    {options.map((option, index) => <div
      key={option.id} role="tabpanel" id={`${id}-panel-${option.id}`}
      aria-labelledby={`${id}-tab-${option.id}`} hidden={index !== active} tabIndex={0}
      className="dh-tool-panel"
    >{index === active && <>
      <div className="dh-tool-summary">
        <h3>{selected.title}</h3>
        <span className="dh-status">{selected.automatic && <Check size={14} aria-hidden="true" />}{selected.status}</span>
        <p>{selected.description}</p>
        <Link className="dh-text-link" to="/dashboard/personal#agent-guide">{selected.action}<ArrowUpRight size={17} /></Link>
        {selected.id === 'custom-agent' && <a className="dh-contract-link" href="/downloads/event-contract.md">Read the full event contract <ArrowUpRight size={15} /></a>}
      </div>
      <div className="dh-tool-steps"><ol>{selected.steps.map(([title, description]) => <li key={title}><h4>{title}</h4><p>{description}</p></li>)}</ol><p className="dh-tool-note">{selected.note}</p></div>
    </>}</div>)}
  </div>
}
