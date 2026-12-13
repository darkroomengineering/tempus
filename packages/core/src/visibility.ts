// Visibility gating for Tempus.add({ visibility }).
//
// A gated callback is skipped (paused) while its element is off screen and/or
// while the page is hidden, and flagged on resume so Tempus can clamp its
// first deltaTime. That clamp matters after the page was hidden, when the
// frame's own delta spans the whole gap; after an off-screen pause the delta
// is already normal, because the callback's fps bucket kept ticking.
//
// One IntersectionObserver is shared per (rootMargin, threshold) pair, and one
// visibilitychange listener is shared by every gated callback, so gating N
// callbacks costs the same handful of browser observers as gating one.

import type { TempusVisibilityOptions } from './types'

// The bits of a callback entry this module reads and writes.
export type VisibilityTarget = {
  // True while the callback is allowed to run.
  visible: boolean
  // Set when `visible` flips back to true; cleared by Tempus after the first
  // run so only that run gets the clamped deltaTime.
  resumed: boolean
}

type Gate = {
  target: VisibilityTarget
  // Unknown (false) until IntersectionObserver reports the element, so an
  // off-screen callback never runs a wasted frame at startup.
  intersecting: boolean
  // Whether this gate cares about an element / about the page being hidden.
  hasElement: boolean
  page: boolean
}

function update(gate: Gate) {
  const pageVisible =
    !gate.page ||
    typeof document === 'undefined' ||
    document.visibilityState !== 'hidden'
  const visible = pageVisible && (!gate.hasElement || gate.intersecting)

  if (visible && !gate.target.visible) gate.target.resumed = true
  gate.target.visible = visible
}

// --- Page visibility --------------------------------------------------------

const pageGates = new Set<Gate>()
let listening = false

function onVisibilityChange() {
  for (const gate of pageGates) update(gate)
}

function watchPage(gate: Gate) {
  pageGates.add(gate)
  if (!listening && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange)
    listening = true
  }
}

function unwatchPage(gate: Gate) {
  pageGates.delete(gate)
  if (listening && pageGates.size === 0) {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    listening = false
  }
}

// --- Element visibility -----------------------------------------------------

type SharedObserver = {
  observer: IntersectionObserver
  gates: Map<Element, Set<Gate>>
}

const observers = new Map<string, SharedObserver>()

function watchElement(
  gate: Gate,
  element: Element,
  rootMargin: string,
  threshold: number
) {
  const key = `${rootMargin}|${threshold}`
  let shared = observers.get(key)

  if (!shared) {
    const gates = new Map<Element, Set<Gate>>()
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const set = gates.get(entry.target)
          if (!set) continue
          // With threshold 0, isIntersecting is the reliable signal (an
          // edge-adjacent element can intersect with a ratio of 0).
          const intersecting =
            threshold > 0
              ? entry.intersectionRatio >= threshold
              : entry.isIntersecting
          for (const g of set) {
            g.intersecting = intersecting
            update(g)
          }
        }
      },
      { rootMargin, threshold }
    )
    shared = { observer, gates }
    observers.set(key, shared)
  }

  let set = shared.gates.get(element)
  if (!set) {
    set = new Set()
    shared.gates.set(element, set)
    shared.observer.observe(element)
  } else {
    // Another callback already watches this element: reuse what the observer
    // last reported for it instead of waiting for a callback that won't come.
    const known = set.values().next().value
    if (known) gate.intersecting = known.intersecting
  }
  set.add(gate)

  const current = shared
  return () => {
    const s = current.gates.get(element)
    if (!s) return
    s.delete(gate)
    if (s.size > 0) return
    current.gates.delete(element)
    current.observer.unobserve(element)
    if (current.gates.size === 0) {
      current.observer.disconnect()
      observers.delete(key)
    }
  }
}

// --- Public -----------------------------------------------------------------

function normalize(
  visibility: boolean | Element | TempusVisibilityOptions | null | undefined
): TempusVisibilityOptions | undefined {
  if (!visibility) return undefined
  if (visibility === true) return {}
  // Plain objects are options; anything else is an element. (Not
  // `instanceof Element`, which fails for elements from another frame.)
  const proto = Object.getPrototypeOf(visibility)
  if (proto === Object.prototype || proto === null) {
    return visibility as TempusVisibilityOptions
  }
  return { element: visibility as Element }
}

// Starts gating `target` according to `visibility`. Returns a cleanup function,
// or undefined when the option doesn't gate anything.
export function watchVisibility(
  target: VisibilityTarget,
  visibility: boolean | Element | TempusVisibilityOptions | null | undefined
): (() => void) | undefined {
  const options = normalize(visibility)
  if (!options) return undefined

  const { element, rootMargin = '0px', threshold = 0 } = options
  const page = options.page ?? true
  const hasElement = !!element && typeof IntersectionObserver !== 'undefined'

  if (!hasElement && !page) return undefined

  const gate: Gate = { target, intersecting: false, hasElement, page }

  // Element first: the IntersectionObserver constructor throws on an invalid
  // rootMargin or threshold, and nothing must be left registered when it does.
  const unwatchElement =
    hasElement && element
      ? watchElement(gate, element, rootMargin, threshold)
      : undefined
  if (page) watchPage(gate)

  // Compute the starting state without flagging a "resume": the callback has
  // never run, so there's no paused gap to hide.
  update(gate)
  target.resumed = false

  return () => {
    if (page) unwatchPage(gate)
    unwatchElement?.()
    // Leave the target runnable; it is being removed anyway.
    target.visible = true
  }
}
