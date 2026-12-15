import { useMemo, useState, useEffect } from 'react'
import { dateOf, dayOf, fromISO, iso, modelID, priceID, type Row } from './stats'

export function useReport<T extends Row>(all: T[]) {
  const [today, setToday] = useState(() => dayOf(new Date()))
  useEffect(() => {
    const tick = setInterval(() => setToday(dayOf(new Date())), 60000)
    return () => clearInterval(tick)
  }, [])
  const [period, setPeriod] = useState('30')
  const [from, setFrom] = useState(iso(today - 29))
  const [until, setUntil] = useState(iso(today))
  const [model, setModel] = useState('')
  const [session, setSession] = useState('')
  const [tool, setTool] = useState('')
  const [source, setSource] = useState('')
  const [budgets, setBudgets] = useState<Record<string, string>>({})
  const [metric, setMetric] = useState<'tokens'|'price'>('tokens')
  const resetFilters = () => {
    setPeriod('30'); setFrom(iso(today - 29)); setUntil(iso(today))
    setSession(''); setModel(''); setTool(''); setSource(''); setMetric('tokens')
  }
  const clear = () => { resetFilters(); setBudgets({}) }
  const models = useMemo(() => new Map(all.map(({event:e}) => [modelID(e), e])), [all])
  const tools = [...new Set(all.map(r => r.event.integration))].sort()
  const sessions = [...new Set(all.flatMap(r => r.event.session_id ? [r.event.session_id] : []))]
  const scoped = useMemo(() => all.filter(({event:e}) =>
    (!session || session === e.session_id) && (!tool || tool === e.integration) && (!model || modelID(e) === model)
  ), [all, model, session, tool])
  const start = period === 'custom' ? fromISO(from) : period === 'all' ?
    Math.min(today, ...scoped.map(dateOf)) : today - Number(period) + 1
  const end = period === 'custom' ? fromISO(until) : today
  const valid = start <= end && end <= today
  const rows = useMemo(() => valid ? scoped.filter(r => dateOf(r) >= start && dateOf(r) <= end) : [], [scoped,start,end,valid])
  const previous = useMemo(() => valid && period !== 'all' ? scoped.filter(r =>
    dateOf(r) >= start - (end - start + 1) && dateOf(r) < start) : [], [scoped, start, end, period, valid])
  const sources = [...new Set(all.map(r => priceID(r.event)).filter(Boolean))].sort((a,b) =>
    Number(a.endsWith(':estimated')) - Number(b.endsWith(':estimated')) || a.localeCompare(b))
  const price = source || sources.find(s => rows.some(r => priceID(r.event) === s)) || sources[0] || 'USD:provider_reported'
  const [currency, kind] = price.split(':')
  const budget = budgets[price] ?? ''
  const setBudget = (value: string) => setBudgets(old => ({ ...old, [price]:value }))
  return { start, end, today, valid, period, setPeriod, from, setFrom, until, setUntil, model, setModel, models,
    tool, setTool, tools, session, setSession, sessions, price, setSource, sources, currency, kind, metric,
    setMetric, scoped, rows, previous, budget, setBudget, resetFilters, clear }
}
export type Report = ReturnType<typeof useReport>
