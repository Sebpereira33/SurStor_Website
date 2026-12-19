import type { EventData } from '../../../src/analytics/stats';
import { estimate, type Catalog } from '../../../src/analytics/pricing';
import { micros } from './usage';

export type Metric = EventData & { usage_status: string };
export type Member = { id: string; username: string; createdAt: number; rows: Metric[]; conflicts: number };
export type Interval = 'day' | 'week' | 'month';
const DAY = 86400000;

function total() {
  return { events: 0, usdCount: 0, input: 0, output: 0, estimated: 0n, reported: 0n, other: new Map<string, bigint>(),
    missingCost: 0, incomplete: 0, last: '', users: new Set<string>() };
}
export type Total = ReturnType<typeof total>;

export function period(day: string, interval: Interval) {
  if (interval === 'day') return day;
  if (interval === 'month') return day.slice(0, 7);
  const date = new Date(day + 'T00:00:00Z');
  return new Date(date.getTime() - (date.getUTCDay() + 6) % 7 * DAY).toISOString().slice(0, 10);
}

export function summarize(members: Member[], catalog: Catalog, days: number, interval: Interval, now = Date.now()) {
  const start = days ? new Date(now - (days - 1) * DAY).toISOString().slice(0,10) : '';
  const all = total();
  const users = new Map<string, Total>();
  const models = new Map<string, Total>();
  const tools = new Map<string, Total>();
  const series = new Map<string, Total>();
  function bucket(map: Map<string, Total>, key: string) {
    if (!map.has(key)) map.set(key, total());
    return map.get(key)!;
  }
  for (const member of members) {
    const account = bucket(users, member.id);
    for (const row of member.rows) {
      const day = row.occurred_at.slice(0, 10);
      if (day < start) continue;
      const cost = row.cost ?? estimate(row, catalog);
      const amount = cost ? micros(cost.amount) : 0n;
      for (const t of [all, account, bucket(models, row.provider + ' · ' + row.model),
        bucket(tools, row.integration), bucket(series, period(day, interval))]) {
        t.users.add(member.id);
        t.events++;
        t.input += row.input_tokens ?? 0;
        t.output += row.output_tokens ?? 0;
        if (row.usage_status !== 'reported') t.incomplete++;
        if (day > t.last) t.last = day;
        if (!cost) t.missingCost++;
        else if (cost.currency !== 'USD') t.other.set(cost.currency, (t.other.get(cost.currency) ?? 0n) + amount);
        else {
          t.usdCount++;
          if (cost.kind === 'estimated') t.estimated += amount;
          else t.reported += amount;
        }
      }
    }
  }
  return { all, users, models, tools, series };
}
