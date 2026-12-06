import { Routes, Route } from 'react-router'
import Home from './pages/Home'
import LocalMemory from './pages/LocalMemory'
import DashboardHome from './pages/DashboardHome'

import UsageDashboard from './pages/UsageDashboard'

import { lazy, Suspense } from 'react'
const PersonalUsage = lazy(() => import('./pages/PersonalUsage'))
const SignIn = lazy(() => import('./pages/SignIn'))

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<DashboardHome />} />
      <Route path="/sign-in" element={<Suspense fallback={<p role="status">Loading sign-in…</p>}><SignIn /></Suspense>} />
      <Route path="/sign-up" element={<Suspense fallback={<p role="status">Loading registration…</p>}><SignIn register /></Suspense>} />
      <Route path="/dashboard/personal" element={<Suspense fallback={<p role="status">Loading personal workspace…</p>}><PersonalUsage /></Suspense>} />
      <Route path="/dashboard" element={<UsageDashboard />} />
      <Route path="/enterprise" element={<Home />} />
      <Route path="/local-memory" element={<LocalMemory />} />
    </Routes>
  )
}
