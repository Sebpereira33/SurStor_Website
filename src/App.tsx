import { Routes, Route } from 'react-router'
import Home from './pages/Home'
import LocalMemory from './pages/LocalMemory'
import DashboardHome from './pages/DashboardHome'

import UsageDashboard from './pages/UsageDashboard'

import { useEffect } from 'react'

function PrivateWorkspace() {
  useEffect(() => {
    const start = window.location.pathname.startsWith('/sign-up') ? '#register' : ''
    window.location.replace('/vault/' + start)
  }, [])
  return <p role="status">Opening your encrypted workspace… <a href="/vault/">Continue</a></p>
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
