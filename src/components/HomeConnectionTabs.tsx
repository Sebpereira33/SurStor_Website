import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { Link } from 'react-router'
import { ArrowUpRight, Check, Terminal, FileUp } from 'lucide-react'

const options = [
  {
    id: 'agent', name: 'Agent', icon: Terminal, status: 'Automatic hooks', automatic: true,
    title: 'Connect an agent.',
    description: 'Send usage from Claude Code or Codex after each turn. Cursor and Claude Desktop can report measured counts through MCP.',
    steps: [
      ['Generate an API key', 'Open Connect & import and choose your tool. Each key can only upload usage.'],
      ['Install the connector', 'Follow the terminal instructions. Paste the key at the hidden prompt and restart your tool.'],
      ['Check your dashboard', 'Run a model request. The dashboard checks for new records every 30 seconds while open.'],
    ],
    note: 'The connector encrypts usage locally. It never sends prompts, responses or your dashboard password.',
    action: 'Open workspace',
  },
  {
    id: 'file', name: 'Usage file', icon: FileUp, status: 'Browser import', automatic: false,
    title: 'Bring your usage history.',
    description: 'Import JSON or JSON Lines containing real counts from your model provider or local runtime.',
    steps: [
      ['Prepare your file', 'Use one event per request. Include cache reads and writes in your input count.'],
      ['Review your records', 'Choose Connect & import in your workspace. Your browser checks the file locally.'],
      ['Encrypt and save', 'Confirm the import, then compare tokens and prices by model.'],
    ],
    note: 'Include only usage metadata. Leave prompts, responses and credentials out of the file.',
    action: 'Open workspace',
  },
  {
    id: 'reporter', name: 'Terminal', icon: Terminal, status: 'Interactive upload', automatic: false,
    title: 'Report from your terminal.',
    description: 'Use the Python reporter for files exported by an agent or IDE. It encrypts each record on your computer.',
    steps: [
      ['Set up the reporter', 'Open Connect & import and follow the Python installation instructions.'],
      ['Check your connection', 'Run the connection check and enter your password at the local prompt.'],
      ['Send a usage file', 'Run the reporter with your file, then refresh your dashboard.'],
    ],
    note: 'The reporter skips identical retries. Keep your password and recovery code out of agent settings.',
    action: 'See setup',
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
        <Link className="dh-text-link" to="/dashboard/personal">{selected.action}<ArrowUpRight size={17} /></Link>
        {selected.id === 'file' && <a className="dh-contract-link" href="/downloads/event-contract.md">Read the full event contract <ArrowUpRight size={15} /></a>}
      </div>
      <div className="dh-tool-steps"><ol>{selected.steps.map(([title, description]) => <li key={title}><h4>{title}</h4><p>{description}</p></li>)}</ol><p className="dh-tool-note">{selected.note}</p></div>
    </>}</div>)}
  </div>
}
