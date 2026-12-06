import { useEffect, useState } from 'react'
import type { Session, SupabaseClient } from '@supabase/supabase-js'
import { getDashboardAuth } from '../lib/dashboard-auth'

export default function useDashboardAuth() {
  const [client, setClient] = useState<SupabaseClient | null>(null)
  const [session, setSession] = useState<Session | null>(null)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const [callbackFailed, setCallbackFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    let unsubscribe: (() => void) | undefined
    setReady(false)
    setError('')
    void getDashboardAuth().then(async result => {
      if (!active) return
      setClient(result.client)
      setCallbackFailed(result.callbackFailed)
      let eventReceived = false
      const { data } = result.client.auth.onAuthStateChange((_event, nextSession) => {
        if (!active) return
        eventReceived = true
        setSession(nextSession)
        setReady(true)
      })
      unsubscribe = () => data.subscription.unsubscribe()
      const initial = await result.client.auth.getSession()
      if (!active) return
      if (initial.error) throw initial.error
      if (!eventReceived) setSession(initial.data.session)
      setReady(true)
    }).catch(() => {
      if (!active) return
      setError('Sign-in is temporarily unavailable. Please try again shortly.')
      setReady(true)
    })
    return () => { active = false; unsubscribe?.() }
  }, [attempt])

  return { client, session, ready, error, callbackFailed, retry: () => setAttempt(value => value + 1) }
}
