import type { RefObject } from 'react'
import type { TempusOptions, TempusVisibleOptions } from 'tempus'

export type VisibleTarget =
  | Element
  | RefObject<Element | null>
  | null
  | undefined

// Same as Tempus.add's `visible`, but `element` (or `visible` itself) may also
// be a React ref.
export type UseTempusVisible =
  | boolean
  | VisibleTarget
  | (Omit<TempusVisibleOptions, 'element'> & { element?: VisibleTarget })

function isRef(value: unknown): value is RefObject<Element | null> {
  if (typeof value !== 'object' || value === null || !('current' in value)) {
    return false
  }
  // A ref is a plain object; an element is not.
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export type ResolvedVisible = {
  // True when a ref was given but holds no element yet. The element can't be
  // seen, so the callback must not run; the hook subscribes once the ref is
  // filled on a later render.
  pending: boolean
  // What to pass to Tempus.add.
  visible: TempusOptions['visible']
  // Primitives and stable references describing `visible`, so an inline
  // options object doesn't resubscribe on every render.
  key: unknown[]
}

// Reads refs, so call it from an effect (after the element has mounted).
export function resolveVisible(visible: UseTempusVisible): ResolvedVisible {
  if (typeof visible === 'boolean' || visible == null) {
    return { pending: false, visible, key: [visible] }
  }

  if (isRef(visible)) {
    const element = visible.current
    return { pending: !element, visible: element, key: [element] }
  }

  const proto = Object.getPrototypeOf(visible)
  if (proto !== Object.prototype && proto !== null) {
    // An element.
    return { pending: false, visible: visible as Element, key: [visible] }
  }

  const {
    element: target,
    rootMargin,
    threshold,
    page,
  } = visible as Exclude<UseTempusVisible, VisibleTarget | boolean>
  const element = isRef(target) ? target.current : target
  return {
    pending: isRef(target) && !element,
    visible: { element, rootMargin, threshold, page },
    key: ['options', element, rootMargin, threshold, page],
  }
}
