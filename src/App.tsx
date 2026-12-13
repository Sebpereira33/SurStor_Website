import { Link, Routes, Route } from 'react-router'
import Home from './pages/Home'
import LocalMemory from './pages/LocalMemory'
import DashboardHome from './pages/DashboardHome'

import UsageDashboard from './pages/UsageDashboard'

import { useEffect, useState } from 'react'

function PrivateWorkspace() {
  const [unavailable, setUnavailable] = useState(false)
  useEffect(() => {
    const abort = new AbortController()
    const timer = window.setTimeout(() => abort.abort(), 8000)
    let active = true
    async function openWorkspace() {
      try {
        const response = await fetch('/healthz', {
          cache: 'no-store', credentials: 'omit', signal: abort.signal,
        })
        if (!response.ok || (await response.json()).status !== 'ok') {
          throw new Error('Workspace unavailable')
        }
        const register = window.location.pathname.startsWith('/sign-up')
        if (active) window.location.replace(register ? '/vault#register' : '/vault')
      } catch {
        if (active) setUnavailable(true)
      } finally {
        window.clearTimeout(timer)
      }
    }
    void openWorkspace()
    return () => {
      active = false
      window.clearTimeout(timer)
      abort.abort()
    }
  }, [])
  return <main className="dashboard-home grid min-h-screen place-items-center px-6">
    <section className="max-w-md">
      <Link to="/" className="dh-brand"><img src="/surstor-logo-transparent.png" alt="" width="36" height="36" />SurStor</Link>
      <h1 role="status" className="my-6 text-3xl font-semibold">
        {unavailable ? 'Your dashboard is temporarily unavailable' : 'Opening your encrypted workspace…'}
      </h1>
      {unavailable && <>
        <p>Please try again in a few minutes. You can still explore the sample dashboard with fictional data.</p>
        <div className="dh-actions">
          <button className="dh-button" onClick={() => window.location.reload()}>Try again</button>
          <Link className="dh-text-link" to="/dashboard">View sample dashboard</Link>
        </div>
      </>}
    </section>
  </main>
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<DashboardHome />} />
      <Route path="/sign-in" element={<PrivateWorkspace />} />
      <Route path="/sign-up" element={<PrivateWorkspace />} />
      <Route path="/dashboard/personal" element={<PrivateWorkspace />} />
      <Route path="/dashboard" element={<UsageDashboard />} />
      <Route path="/enterprise" element={<Home />} />
      <Route path="/local-memory" element={<LocalMemory />} />
    </Routes>
  )
}
