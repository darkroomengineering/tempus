'use client'

import { useEffect, useRef } from 'react'
import type { TempusCallback, TempusOptions } from 'tempus'
import Tempus from 'tempus'
import {
  resolveVisibility,
  type UseTempusVisibility,
} from './resolve-visibility'

type UseTempusOptions = Omit<TempusOptions, 'visibility'> & {
  // Same as Tempus.add's `visibility`, but `element` (or `visibility` itself) may
  // also be a React ref. While the ref is empty the callback doesn't run; it
  // starts once the element is there on a later render of this component.
  visibility?: UseTempusVisibility
}

function useTempus(callback: TempusCallback, options?: UseTempusOptions) {
  // avoid re-rendering when callback changes
  // e.g: callback is a function that depends on a state
  // and is not a useCallback
  const callbackRef = useRef(callback)
  callbackRef.current = callback

  const { order, priority, fps, label, visibility } = options ?? {}

  const subscription = useRef<{
    key: unknown[]
    remove: (() => void) | undefined
  } | null>(null)

  // Runs after every render and resubscribes only when an option value really
  // changed. Not a dependency array, for two reasons:
  // - a ref's element is only known after commit, and can appear or change on
  //   any later render without the ref object itself changing;
  // - comparing the values themselves means an inline options object doesn't
  //   resubscribe on every render. (Not JSON.stringify: it turns Infinity and
  //   -Infinity into null, so e.g. order: Infinity -> -Infinity went unnoticed.)
  useEffect(() => {
    const resolved = resolveVisibility(visibility)
    const key = [order, priority, fps, label, resolved.pending, ...resolved.key]

    const current = subscription.current
    if (
      current &&
      current.key.length === key.length &&
      current.key.every((value, i) => Object.is(value, key[i]))
    ) {
      return
    }

    current?.remove?.()
    subscription.current = {
      key,
      remove: resolved.pending
        ? undefined
        : Tempus.add(
            // Return the result so an async callback's rejection reaches
            // Tempus (and Tempus.onError) instead of becoming an unhandled
            // rejection.
            (...args) => callbackRef.current(...args),
            { order, priority, fps, label, visibility: resolved.visibility }
          ),
    }
  })

  useEffect(() => {
    return () => {
      subscription.current?.remove?.()
      subscription.current = null
    }
  }, [])
}

export type { UseTempusOptions }
export { useTempus }
