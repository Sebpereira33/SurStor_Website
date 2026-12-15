import { useEffect, useState } from 'react'
import { bundled, validCatalog, type Catalog } from './pricing'
import type { Row } from './stats'

export function useCatalog() {
  const [catalog,setCatalog] = useState(bundled)
  useEffect(()=>{
    if (import.meta.env.DEV) return
    const controller = new AbortController()
    async function load() {
      try {
        const response = await fetch('/prices.json', {cache:'no-store',credentials:'omit',
          referrerPolicy:'no-referrer',redirect:'error',signal:controller.signal})
        if (!response.ok) return
        const next: Catalog = await response.json()
        if (validCatalog(next) && !controller.signal.aborted)
          setCatalog(old=>next.checked >= old.checked ? next : old)
      } catch { /* The bundled catalog still covers its own dates when offline. */ }
    }
    void load()
    const timer = setInterval(load, 3600000)
    return ()=>{ clearInterval(timer); controller.abort() }
  },[])
  return catalog
}

export function PricingInfo({catalog,rows,sample=false}:{catalog:Catalog; rows:Row[]; sample?:boolean}) {
  const missing = rows.filter(r=>!r.event.cost)
  const reported = rows.filter(r=>r.event.cost?.kind==='provider_reported').length
  const estimated = rows.length - missing.length - reported
  const stale = catalog.checked < new Date().toISOString().slice(0,10)
  return <details className="sr-pricing">
    <summary>Pricing · {reported} reported · {estimated} estimated · {missing.length} unpriced · {stale?'Last available':'Checked'} {catalog.checked} UTC</summary>
    <p>Standard USD text rates from LiteLLM, cross-checked with Models.dev. Estimates represent API usage and may differ from subscription charges. Unspecified cache tokens use the base input rate. Cache writes use the standard short-duration rate.</p>
    <p>{sample?'The sample applies the latest available rates to all fictional activity.':
      'Supplied costs take priority. Rate history starts '+catalog.versions[0].from+' UTC. The dashboard leaves unsupported models, missing counts and dates outside the catalog unpriced.'}</p>
    {missing.length>0 && <p>Requests without a price · {[...new Set(missing.map(r=>r.event.provider+' / '+r.event.model))].join(', ')}</p>}
  </details>
}
