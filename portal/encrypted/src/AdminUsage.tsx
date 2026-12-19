import { useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { auth } from '../../../vault/frontend/src/auth';
import type { Catalog } from '../../../src/analytics/pricing';
import { summarize, type Interval, type Member, type Metric, type Total } from './admin';
import './admin.css';

const number = (n: number) => n.toLocaleString('en-US');
const tokens = (t: Total) => t.input + t.output;
function money(n: bigint) {
  return (n / 1000000n).toLocaleString('en-US') + '.' + (n % 1000000n).toString().padStart(6,'0').replace(/(\d{2,}?)0+$/, '$1');
}
function usd(t: Total) {
  return t.usdCount > 0
    ? '$' + money(t.reported + t.estimated) : '—';
}
function Ranking({ title, data }: { title: string; data: Map<string, Total> }) {
  const ranked = [...data].sort((a,b) => tokens(b[1]) - tokens(a[1]));
  const max = Math.max(1, ranked.length ? tokens(ranked[0][1]) : 0);
  return <section><h2>{title}</h2>
    {ranked.length === 0 && <p>No reports in this period.</p>}
    <div className="operator-ranks">{ranked.map(([name, t]) => <div key={name}>
      <div><strong>{name}</strong><span>{number(tokens(t))} tokens · {usd(t)}</span></div>
      <div className="operator-track"><i style={{width: tokens(t) * 100 / max + '%'}} /></div>
    </div>)}</div>
  </section>;
}

export default function AdminUsage({ catalog }: { catalog: Catalog }) {
  const [members, setMembers] = useState<Member[]>();
  const [error, setError] = useState('');
  const [warning, setWarning] = useState(false);
  const [version, refresh] = useState(0);
  const [account, selectAccount] = useState('');
  const [days, setDays] = useState(30);
  const [interval, setInterval] = useState<Interval>('day');
  useEffect(() => {
    let active = true;
    setMembers(undefined); setError(''); setWarning(false);
    async function load() {
      const directory = await auth.adminAccounts();
      if (!active) return;
      const result: Member[] = [];
      for (const user of directory.accounts) {
        const data = await auth.adminUsage<Metric>(user.id);
        if (!active) return;
        result.push({ ...user, ...data });
      }
      setWarning(directory.writeWarning);
      setMembers(result.sort((a,b) => a.username.localeCompare(b.username)));
    }
    void load().catch(e => { if (active) setError(e instanceof Error ? e.message : 'Unable to load accounts.'); });
    return () => { active = false; };
  }, [version]);
  const chosen = useMemo(() => (members ?? []).filter(u => !account || account === u.id), [members, account]);
  const { all, users, models, tools, series } = useMemo(() => summarize(chosen, catalog, days, interval), [chosen, catalog, days, interval]);
  const timeline = [...series].sort(([a],[b]) => b.localeCompare(a));
  const peak = timeline.reduce((n, [, t]) => Math.max(n, tokens(t)), 1);
  const conflicts = chosen.reduce((sum,u) => sum + u.conflicts, 0);
  return <div className="operator">
    <div className="usage-title"><div><h1>Account usage</h1>
      <p>Activity across SurStor accounts. Dates use UTC.</p></div>
      <button className="button secondary" disabled={!members && !error} onClick={() => refresh(v => v + 1)}><RefreshCw size={16}/>Refresh</button>
    </div>
    {error ? <p className="usage-error" role="alert">{error}</p> : !members ? <p role="status">Loading account activity…</p> : <>
      {warning && <p className="usage-error" role="alert">Some usage summaries could not be saved. Totals may be incomplete.</p>}
      {conflicts > 0 && <p className="usage-error">{conflicts} conflicting event IDs excluded across all dates.</p>}
      <div className="operator-filters">
        <label>Account<select value={account} onChange={e => selectAccount(e.target.value)}>
          <option value="">All accounts</option>{members.map(m => <option key={m.id} value={m.id}>{m.username}</option>)}
        </select></label>
        <label>Period<select value={days} onChange={e => setDays(Number(e.target.value))}>
          {[7,30,90,0].map(d => <option value={d} key={d}>{d ? 'Last ' + d + ' days' : 'All time'}</option>)}
        </select></label>
        <label>Group activity<select value={interval} onChange={e => setInterval(e.target.value as Interval)}>
          <option value="day">Daily</option><option value="week">Weekly</option><option value="month">Monthly</option>
        </select></label>
      </div>
      <dl className="operator-totals">
        <div><dt>Active / registered</dt><dd>{all.users.size} / {chosen.length}</dd></div>
        <div><dt>Reports</dt><dd>{number(all.events)}</dd></div>
        <div><dt>Tokens</dt><dd>{number(tokens(all))}</dd></div>
        <div><dt>Cost · USD</dt><dd>{usd(all)}</dd></div>
      </dl>
      <p className="operator-note">An active account has at least one report in this period. USD includes ${money(all.reported)} reported and ${money(all.estimated)} estimated.
        {[...all.other].map(([c,n]) => ' Plus ' + c + ' ' + money(n) + '.')} {all.missingCost} unpriced. {all.incomplete} estimated or incomplete reports.</p>
      <section><h2>Accounts</h2>
        <div className="operator-scroll" tabIndex={0} role="region" aria-label="Usage by account">
          <table><thead><tr>{['Account','Registered','Last report','Reports','Input','Output','USD'].map(h => <th key={h}>{h}</th>)}</tr></thead>
            <tbody>{[...chosen].sort((a,b) => tokens(users.get(b.id)!) - tokens(users.get(a.id)!)).map(u => {
              const t = users.get(u.id)!;
              return <tr key={u.id}><td><button className="text-button" onClick={() => selectAccount(account ? '' : u.id)}>{u.username}</button></td>
                <td data-label="Registered">{new Date(u.createdAt).toISOString().slice(0,10)}</td><td data-label="Last report">{t.last || '—'}</td><td data-label="Reports">{number(t.events)}</td>
                <td data-label="Input">{number(t.input)}</td><td data-label="Output">{number(t.output)}</td><td data-label="USD">{usd(t)}</td></tr>;
            })}</tbody></table>
        </div>
      </section>
      <section><h2>Activity by {interval}</h2>
        {!timeline.length ? <p>No reports in this period.</p> : <div className="operator-scroll" tabIndex={0} role="region" aria-label="Activity over time">
          <table><thead><tr><th>{interval === 'week' ? 'Week of Monday' : 'Period'}</th><th>Tokens</th><th>Active accounts</th><th>Reports</th><th>USD</th></tr></thead>
            <tbody>{timeline.map(([date,t]) => <tr key={date}><td>{date}</td>
              <td className="operator-count" data-label="Tokens"><div className="operator-track"><i style={{width: tokens(t)*100/peak+'%'}}/></div>{number(tokens(t))}</td>
              <td data-label="Active accounts">{t.users.size}</td><td data-label="Reports">{number(t.events)}</td><td data-label="USD">{usd(t)}</td></tr>)}</tbody></table>
        </div>}
      </section>
      <div className="operator-groups"><Ranking title="Models by provider" data={models}/><Ranking title="Reporting tools" data={tools}/></div>
      <p className="operator-note">Only new reports from Simple mode and updated importers are included. Tools appear after they report usage. Figures are self-reported and may be incomplete. Weeks start on Monday. Only periods with reports are listed.</p>
    </>}
  </div>;
}
