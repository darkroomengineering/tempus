'use client'

import { type RefObject, useEffect, useRef } from 'react'
import type {
  TempusCallback,
  TempusOptions,
  TempusVisibleOptions,
} from 'tempus'
import Tempus from 'tempus'

type VisibleTarget = Element | RefObject<Element | null> | null | undefined

type UseTempusOptions = Omit<TempusOptions, 'visible'> & {
  // Same as Tempus.add's `visible`, but `element` (or `visible` itself) may
  // also be a React ref: it is read inside the effect, once mounted.
  visible?:
    | boolean
    | VisibleTarget
    | (Omit<TempusVisibleOptions, 'element'> & { element?: VisibleTarget })
}

function isElement(value: unknown): value is Element {
  return typeof Element !== 'undefined' && value instanceof Element
}

function isRef(value: unknown): value is RefObject<Element | null> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'current' in value &&
    !isElement(value)
  )
}

function useTempus(callback: TempusCallback, options?: UseTempusOptions) {
  // avoid re-rendering when callback changes
  // e.g: callback is a function that depends on a state
  // and is not a useCallback
  const callbackRef = useRef(callback)
  callbackRef.current = callback

  // Depend on the option values themselves so an inline options object doesn't
  // resubscribe on every render. (Not JSON.stringify: it turns Infinity and
  // -Infinity into null, so e.g. order: Infinity -> -Infinity went unnoticed.)
  const { order, priority, fps, label, visible } = options ?? {}

  // Flatten `visible` into primitives and stable references, for the same
  // reason: an inline `{ element: ref, rootMargin: '100px' }` must not
  // resubscribe every render.
  const isOptionsObject =
    typeof visible === 'object' &&
    visible !== null &&
    !isElement(visible) &&
    !isRef(visible)
  const visibleOptions = isOptionsObject
    ? (visible as Exclude<UseTempusOptions['visible'], VisibleTarget | boolean>)
    : undefined
  const flag = typeof visible === 'boolean' ? visible : undefined
  const target: VisibleTarget = visibleOptions
    ? visibleOptions.element
    : (visible as VisibleTarget)
  const rootMargin = visibleOptions?.rootMargin
  const threshold = visibleOptions?.threshold
  const page = visibleOptions?.page

  useEffect(() => {
    let resolved: TempusOptions['visible'] = flag
    if (flag === undefined) {
      const element = isRef(target) ? target.current : target
      if (element || isOptionsObject) {
        resolved = { element, rootMargin, threshold, page }
      }
    }

    return Tempus.add(
      (...args) => {
        callbackRef.current(...args)
      },
      { order, priority, fps, label, visible: resolved }
    )
  }, [
    order,
    priority,
    fps,
    label,
    flag,
    target,
    isOptionsObject,
    rootMargin,
    threshold,
    page,
  ])
}

export type { UseTempusOptions }
export { useTempus }
