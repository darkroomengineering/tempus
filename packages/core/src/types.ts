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
  // Opt in to adaptive quality: when frames run over budget, Tempus lowers
  // this callback's rate (runs it every 2nd, 3rd... frame it is due) and
  // restores it once there is headroom again. `minFps` is the floor; without
  // it the callback drops to at most a quarter of its rate.
  adaptive?: boolean | { minFps?: number }
}

// Tuning for adaptive quality (`Tempus.adaptive`). `high` and `low` are
// fractions of the frame budget (`1000 / Tempus.targetFps`).
export type TempusAdaptiveConfig = {
  // Degrade one level when the smoothed work per frame stays above this...
  high: number
  // ...and restore one level when the projected work after restoring stays
  // below this. Keep it well under `high`: the gap is the hysteresis.
  low: number
  // Consecutive over-budget frames before degrading.
  downFrames: number
  // Consecutive frames with headroom before restoring. Restoring is slower
  // than degrading on purpose.
  upFrames: number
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
  // Adaptive callbacks only: currently runs once every `divisor` due frames.
  divisor?: number
}

// Receives any error thrown by a callback, or the rejection of a promise it
// returned. `label` is the callback's label, falling back to its function name
// (the function name alone for loops absorbed by patch()); it is '' when there
// is neither. `source` says how the callback was registered.
export type TempusErrorHandler = (
  error: unknown,
  info: { label: string; source: 'add' | 'patch' }
) => void
