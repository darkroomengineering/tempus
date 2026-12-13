'use client'

import { useEffect, useRef } from 'react'
import type { TempusCallback, TempusOptions } from 'tempus'
import Tempus from 'tempus'

function useTempus(callback: TempusCallback, options?: TempusOptions) {
  // avoid re-rendering when callback changes
  // e.g: callback is a function that depends on a state
  // and is not a useCallback
  const callbackRef = useRef(callback)
  callbackRef.current = callback

  // Depend on the option values themselves so an inline options object doesn't
  // resubscribe on every render. (Not JSON.stringify: it turns Infinity and
  // -Infinity into null, so e.g. order: Infinity -> -Infinity went unnoticed.)
  const { order, priority, fps, label, adaptive } = options ?? {}
  // `adaptive` may be an inline object: depend on what it holds instead.
  const isAdaptive = Boolean(adaptive)
  const minFps = typeof adaptive === 'object' ? adaptive.minFps : undefined

  useEffect(() => {
    return Tempus.add(
      // Return the result so an async callback's rejection reaches Tempus
      // (and Tempus.onError) instead of becoming an unhandled rejection.
      (...args) => callbackRef.current(...args),
      { order, priority, fps, label, adaptive: isAdaptive && { minFps } }
    )
  }, [order, priority, fps, label, isAdaptive, minFps])
}

export { useTempus }
