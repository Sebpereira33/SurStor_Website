import { useLayoutEffect, useRef, useState } from 'react'

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

/** Short, interruptible transitions. Assistive technology receives only the final value. */
export default function HomeUsageValue({ value, metric }: { value: number; metric: 'tokens' | 'cost' }) {
  const [display, setDisplay] = useState(value)
  const current = useRef(value)
  const previousMetric = useRef(metric)

  useLayoutEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0
    // Different units cannot be interpolated together: a new metric starts at zero.
    const from = previousMetric.current === metric ? current.current : 0
    previousMetric.current = metric
    const started = performance.now()
    const finish = () => {
      cancelAnimationFrame(frame)
      current.current = value
      setDisplay(value)
    }
    const tick = (now: number) => {
      const progress = Math.min((now - started) / 450, 1)
      const eased = progress === 1 ? 1 : 1 - 2 ** (-10 * progress)
      current.current = from + (value - from) * eased
      setDisplay(current.current)
      if (progress < 1) frame = requestAnimationFrame(tick)
    }
    if (preference.matches || from === value) finish()
    else {
      current.current = from
      setDisplay(from)
      frame = requestAnimationFrame(tick)
    }
    const onPreference = () => { if (preference.matches) finish() }
    preference.addEventListener('change', onPreference)
    return () => {
      cancelAnimationFrame(frame)
      preference.removeEventListener('change', onPreference)
    }
  }, [value, metric])

  const format = (amount: number) => metric === 'cost' ? dollars.format(amount) : compact.format(Math.round(amount))
  return <><span aria-hidden="true">{format(display)}</span><span className="dh-sr-only">{format(value)}</span></>
}
