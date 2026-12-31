import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { Link } from 'react-router'
import { ArrowUpRight, Check, CodeXml, Copy, Download, Terminal, FileUp, MessageCircle, Plug, Workflow } from 'lucide-react'

const integrations = 'https://github.com/Sebpereira33/SurStor_Website/tree/main/integrations'

function InstallPackage({ host }: { host: 'codex' | 'kimi' | 'claude' | 'hooks' }) {
  const [feedback, setFeedback] = useState('')
  const name = host === 'claude' ? 'surstor-usage' : host === 'hooks' ? 'surstor-claude-code' : 'surstor-' + host
  const source = integrations + '/' + name
  const command = {
    codex: '$skill-installer install ' + source,
    kimi: '/plugins install https://www.surstor.net/downloads/surstor-kimi.zip',
    claude: 'https://surstor-dashboard-surstor.testing.lt/vault/api/usage-mcp',
    hooks: 'claude --plugin-url https://www.surstor.net/downloads/surstor-claude-code.zip',
  }[host]
  const guide = {
    codex: integrations + '#codex-skill',
    kimi: source.replace('/tree/', '/blob/') + '/SETUP.md',
    claude: integrations + '#claudeai-skill',
    hooks: integrations + '#claude-code-plugin',
  }[host]
  async function copyCommand() {
    try {
      await navigator.clipboard.writeText(command)
      setFeedback('Copied')
    } catch {
      setFeedback('Select the command above to copy it manually.')
    }
  }
  return <div className="dh-install">
    <code>{command}</code>
    <button type="button" onClick={copyCommand}><Copy size={15} aria-hidden="true" />{host === 'claude' ? 'Copy server URL' : host === 'hooks' ? 'Copy launch command' : 'Copy install command'}</button>
    <span role="status">{feedback}</span>
    <div>
      <a href={'/downloads/' + name + '.zip'} download><Download size={15} aria-hidden="true" />Download ZIP</a>
      <a href={guide} target="_blank" rel="noopener noreferrer">Setup guide<ArrowUpRight size={15} aria-hidden="true" /></a>
    </div>
  </div>
}

const options = [
  {
    id: 'codex', name: 'Codex', icon: CodeXml, status: 'Skill · Local connector', automatic: false,
    title: 'Set up SurStor in Codex.',
    description: 'The skill guides setup and checks your connection. The optional local connector reports measured usage after each turn.',
    steps: [
      ['Install the skill', 'Paste the install command into local Codex, review the source and restart Codex. You can also use the ZIP and setup guide.'],
      ['Connect your workspace', 'Ask “Use $surstor-codex to set up SurStor.” In Connect & import, choose Automatic and Codex. Enter the new key only at the hidden terminal prompt.'],
      ['Verify reporting', 'Restart Codex and review the hooks in /hooks. Ask the skill to check access, then run a task in a fresh session and refresh Usage.'],
    ],
    note: 'The connector reads local session logs, including earlier requests in the session on first use. It encrypts reports on your device. Installing the skill alone sends no usage.',
    action: 'Open workspace',
  },
  {
    id: 'kimi', name: 'Kimi Code', icon: Terminal, status: 'Plugin · OAuth', automatic: false,
    title: 'Connect Kimi Code to SurStor.',
    description: 'Sign in or create your SurStor account in the browser. No API key required.',
    steps: [
      ['Install the plugin', 'Run the install command in Kimi Code and review the plugin. Run /reload, then /mcp-config login plugin-surstor-kimi:surstor.'],
      ['Sign in to SurStor', 'Approve authentication in Kimi. In the browser on this computer, sign in or create an account. Confirm your username and select Allow usage reporting.'],
      ['Check access', 'Ask "Check my SurStor connection without saving usage." To log one measured request, ask Kimi to report it and refresh Usage.'],
    ],
    note: 'Uploads require measured counts and your request. SurStor encrypts reports on the server. Revoke access under Connect & import at any time.',
    action: 'Open workspace',
  },
  {
    id: 'claude', name: 'Claude.ai', icon: MessageCircle, status: 'Skill · OAuth', automatic: false,
    title: 'Connect Claude.ai to SurStor.',
    description: 'Use the skill to preview a measured request and the connector to upload it when you ask.',
    steps: [
      ['Upload the skill', 'Download the ZIP below the server URL. In Claude, open Customize → Skills, choose Upload skill and enable it. Code execution and file creation must be enabled.'],
      ['Add the connector', 'In Customize → Connectors, add a custom connector named SurStor Usage. Paste the server URL and leave the optional client fields blank. Sign in to SurStor and approve usage reporting.'],
      ['Check access', 'Ask "Check my SurStor connection without saving usage." For a report, provide measured counts for one completed request, preview it and ask to upload once.'],
    ],
    note: 'Claude.ai may lack token counts. This connection cannot track chats automatically or read your Vault. Revoke Claude OAuth in Connect & import.',
    action: 'Open workspace',
  },
  {
    id: 'hooks', name: 'Claude Code', icon: Workflow, status: 'Plugin · Local connector', automatic: true,
    title: 'Connect Claude Code.',
    description: 'The local connector reads token counts from session logs after each turn and encrypts the usage report on your device.',
    steps: [
      ['Launch the plugin', 'Run the launch command in your terminal. In Claude Code, run /surstor:setup and choose setup. The plugin loads for this session.'],
      ['Install the connector', 'In Connect & import, select Automatic and Claude Code. Follow the setup steps and enter your key only at the hidden terminal prompt. Restart Claude Code.'],
      ['Run one task', 'Approve the hooks if prompted. After the task finishes, open Usage and select Refresh to see the counts.'],
    ],
    note: 'The user-wide hooks stay active after the plugin closes and can include earlier requests in the session. Prompts and responses stay local.',
    action: 'Open workspace',
  },
  {
    id: 'chatgpt', name: 'ChatGPT', icon: MessageCircle, status: 'Private pilot · OAuth', automatic: false,
    title: 'Connect ChatGPT to SurStor.',
    description: 'Already have access to the private plugin? Sign in with your SurStor account. You can skip API key setup.',
    steps: [
      ['Open the plugin', 'In ChatGPT, open Plugins, choose SurStor Usage (Production) and select Connect. If it’s missing, ask your workspace administrator about pilot access.'],
      ['Approve uploads', 'Sign in to SurStor, unlock your Vault and check the account shown. Select Allow usage reporting. The plugin can upload usage but cannot read your Vault.'],
      ['Test the connection', 'Choose Try in chat and ask “Run surstor_check_connection.” This checks access without saving a usage record.'],
    ],
    note: 'Connecting does not track chats or count tokens. Reports require measured counts for each request. If those are unavailable, import a usage file from your provider.',
    action: 'Open ChatGPT plugins',
  },
  {
    id: 'agent', name: 'Remote MCP', icon: Plug, status: 'Simple mode', automatic: false,
    title: 'Connect a client that supports Bearer keys.',
    description: 'For ChatGPT, choose the ChatGPT tab. For other remote MCP clients, use Simple mode if your tool can report measured token counts.',
    steps: [
      ['Generate an API key', 'Open Connect & import and choose Simple. Generate an upload-only key.'],
      ['Add the server URL', 'Choose Streamable HTTP in your client’s MCP settings. Paste the server URL and enter the Simple key in the Bearer token field.'],
      ['Check your dashboard', 'Ask the agent to check the connection and report measured usage. Refresh your dashboard.'],
    ],
    note: 'Simple mode encrypts metadata on the server before storage. Choose Automatic for on-device encryption and local hooks in Claude Code or Codex.',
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
      ['Set up the reporter', 'In Connect & import, choose Automatic and Other tools. Generate a key and follow the setup instructions.'],
      ['Check your connection', 'Enter the upload key at the setup prompt, then run surstor-agent check custom.'],
      ['Send a usage file', 'Run surstor-agent report custom --file usage.jsonl with your file, then refresh Usage.'],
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
        {(selected.id === 'codex' || selected.id === 'kimi' || selected.id === 'claude' || selected.id === 'hooks') && <InstallPackage key={selected.id} host={selected.id} />}
        <p>When usage reporting is enabled, administrators can see your account, activity dates, tools, models, token counts and costs.</p>
        {selected.id === 'chatgpt'
          ? <a className="dh-text-link" href="https://chatgpt.com/plugins" target="_blank" rel="noopener noreferrer">{selected.action}<ArrowUpRight size={17} /></a>
          : <Link className="dh-text-link" to="/dashboard/personal">{selected.action}<ArrowUpRight size={17} /></Link>}
        {selected.id === 'file' && <a className="dh-contract-link" href="/downloads/event-contract.md">Read the full event contract <ArrowUpRight size={15} /></a>}
      </div>
      <div className="dh-tool-steps"><ol>{selected.steps.map(([title, description]) => <li key={title}><h4>{title}</h4><p>{description}</p></li>)}</ol><p className="dh-tool-note">{selected.note}</p></div>
    </>}</div>)}
  </div>
}
