import type { RefObject } from 'react'
import type { TempusOptions, TempusVisibilityOptions } from 'tempus'

export type VisibilityTarget =
  | Element
  | RefObject<Element | null>
  | null
  | undefined

// Same as Tempus.add's `visibility`, but `element` (or `visibility` itself) may also
// be a React ref.
export type UseTempusVisibility =
  | boolean
  | VisibilityTarget
  | (Omit<TempusVisibilityOptions, 'element'> & { element?: VisibilityTarget })

function isRef(value: unknown): value is RefObject<Element | null> {
  if (typeof value !== 'object' || value === null || !('current' in value)) {
    return false
  }
  // A ref is a plain object; an element is not.
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export type ResolvedVisibility = {
  // True when a ref was given but holds no element yet. The element can't be
  // seen, so the callback must not run; the hook subscribes once the ref is
  // filled on a later render.
  pending: boolean
  // What to pass to Tempus.add.
  visibility: TempusOptions['visibility']
  // Primitives and stable references describing `visibility`, so an inline
  // options object doesn't resubscribe on every render.
  key: unknown[]
}

// Reads refs, so call it from an effect (after the element has mounted).
export function resolveVisibility(
  visibility: UseTempusVisibility
): ResolvedVisibility {
  if (typeof visibility === 'boolean' || visibility == null) {
    return { pending: false, visibility, key: [visibility] }
  }

  if (isRef(visibility)) {
    const element = visibility.current
    return { pending: !element, visibility: element, key: [element] }
  }

  const proto = Object.getPrototypeOf(visibility)
  if (proto !== Object.prototype && proto !== null) {
    // An element.
    return {
      pending: false,
      visibility: visibility as Element,
      key: [visibility],
    }
  }

  const {
    element: target,
    rootMargin,
    threshold,
    page,
  } = visibility as Exclude<UseTempusVisibility, VisibilityTarget | boolean>
  const element = isRef(target) ? target.current : target
  return {
    pending: isRef(target) && !element,
    visibility: { element, rootMargin, threshold, page },
    key: ['options', element, rootMargin, threshold, page],
  }
}
