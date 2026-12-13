// The single object passed to every Tempus callback each tick. `budget()`
// returns the live remaining frame time in ms (= the browser IdleDeadline's
// timeRemaining): positive means headroom, negative means the frame is already
// over budget. Gate expensive work on it, e.g. `if (budget() > 0) doWork()`.
export type TempusState = {
  time: number
  deltaTime: number
  frame: number
  budget: () => number
}

export type TempusCallback = (state: TempusState) => void

export type TempusOptions = {
  // Sort key for execution order within a frame — lower runs first, like CSS
  // `order`. Default 0. Negative values run before the default, positive after.
  order?: number
  /** @deprecated Use `order` instead. Kept as an alias for backwards compat. */
  priority?: number
  fps?: number | string
  label?: string
  // Pause the callback while it can't be seen, and resume it with a sane
  // deltaTime (one frame's worth, not the whole time it was paused).
  // - `true`: pause while the page/tab is hidden.
  // - an Element: pause while that element is off screen or the page is hidden.
  // - an object: the same, with IntersectionObserver tuning (see below).
  // Default: always run.
  visibility?: boolean | Element | TempusVisibilityOptions | null
}

export type TempusVisibilityOptions = {
  // Element to watch with IntersectionObserver. Omit to only watch the page.
  element?: Element | null
  // IntersectionObserver rootMargin, e.g. '200px' to resume slightly before the
  // element scrolls in. Default '0px'.
  rootMargin?: string
  // Fraction of the element that must be on screen (0-1). Default 0 (any pixel).
  threshold?: number
  // Also pause while the page/tab is hidden. Default true.
  page?: boolean
}

export type UID = number

// Normalized per-callback timing returned by Tempus.inspect(), consumed by
// tempus/profiler. Covers both Tempus.add() callbacks (source: 'add') and loops
// absorbed by Tempus.patch() (source: 'patch') with a single shape.
export type TempusCallbackInfo = {
  label: string
  samples: number[]
  order: number
  fps: number | string
  source: 'add' | 'patch'
  // False while a `visibility`-gated callback is paused. Always true otherwise.
  visible: boolean
}

// Receives any error thrown by a callback, or the rejection of a promise it
// returned. `label` is the callback's label, falling back to its function name
// (the function name alone for loops absorbed by patch()); it is '' when there
// is neither. `source` says how the callback was registered.
export type TempusErrorHandler = (
  error: unknown,
  info: { label: string; source: 'add' | 'patch' }
) => void
