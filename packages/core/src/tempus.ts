// Infinity = max FPS (system default)

import { version } from '../../../package.json'
import Clock from './clock'
import type {
  TempusAdaptiveConfig,
  TempusCallback,
  TempusCallbackInfo,
  TempusErrorHandler,
  TempusOptions,
  TempusState,
  UID,
} from './types'
import { getUID } from './uid'

const isClient = typeof window !== 'undefined'

// Bound so they can be called bare (`originalRAF(cb)`) without "Illegal
// invocation" — native rAF requires `this === window` in some browsers.
const originalRAF = (isClient &&
  window.requestAnimationFrame.bind(
    window
  )) as typeof window.requestAnimationFrame
const originalCancelRAF = (isClient &&
  window.cancelAnimationFrame.bind(
    window
  )) as typeof window.cancelAnimationFrame

if (isClient) {
  ;(window as any).tempusVersion = version
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return !!value && typeof (value as { then?: unknown }).then === 'function'
}

function stopwatch(callback: () => void) {
  const now = performance.now()
  callback()
  return performance.now() - now
}

// How many recent per-frame durations to retain per callback — shared by both
// Tempus.add() callbacks and loops absorbed by Tempus.patch() so timing is
// sampled identically everywhere.
const SAMPLE_WINDOW = 60

// Record a per-frame duration in a rolling window, mutating in place.
function pushSample(samples: number[], duration: number) {
  samples.push(duration)
  if (samples.length > SAMPLE_WINDOW) samples.shift()
}

// Drop an absorbed loop's row once it hasn't run for this many frames (it
// stopped rescheduling), so dead loops disappear from the profiler view.
const PATCH_STALE_FRAMES = 120

type PatchEntry = {
  callback: FrameRequestCallback
  label: string
  samples: number[]
  lastFrame: number
}

// Per-callback state for callbacks added with `adaptive`. When the frame runs
// over budget, Tempus raises a global quality level; an adaptive callback then
// only runs on every Nth frame its bucket is due (N = its divisor), down to
// its `minFps` floor.
type AdaptiveState = {
  minFps?: number
  // Counts the frames this callback was due; it runs when `tick` is a multiple
  // of its divisor. Starts at `phase`, a different offset per callback, so
  // degraded callbacks take turns instead of all landing on the same frame.
  phase: number
  tick: number
  // deltaTime accumulated over skipped frames, so the callback sees the full
  // time since it last ran rather than a single frame's delta.
  skippedDelta: number
  // Smoothed cost (ms) of one run, used to estimate the load at any level
  // (see TempusImpl.projectLoad).
  cost: number
}

// Default floor when `adaptive: true` has no `minFps`: never run less than
// once every this many due frames (60fps -> 15fps).
const ADAPTIVE_DEFAULT_MAX_DIVISOR = 4

// Smoothing factor for the averages driving adaptive quality.
const ADAPTIVE_EMA = 0.2

// Outlier-resistant moving average. A sample can only pull the average up by
// a bounded amount per update (twice the average plus `slack`), so a single
// long frame (GC pause, shader compile, first-run JIT) barely moves it, while
// a sustained rise still converges within a few updates because the bound
// grows with the average.
function smooth(average: number, sample: number, slack: number) {
  return (
    average + (Math.min(sample, average * 2 + slack) - average) * ADAPTIVE_EMA
  )
}

type CallbackEntry = {
  callback: TempusCallback
  order: number
  uid: UID
  label: string
  samples: number[]
  // Cleared by remove() so a callback unsubscribed mid-frame is skipped even
  // though the frame is still iterating the array it used to be in.
  active: boolean
  // Set while the callback keeps throwing, so a callback that fails on every
  // run is reported once per streak instead of once per frame.
  failing: boolean
  adaptive?: AdaptiveState
}

function createAdaptiveState(
  option: NonNullable<TempusOptions['adaptive']>
): AdaptiveState {
  const phase = Framerate.adaptiveCount++
  return {
    minFps: typeof option === 'object' ? option.minFps : undefined,
    phase,
    tick: phase,
    skippedDelta: 0,
    cost: 0,
  }
}

class Framerate {
  // Bumped on every add()/remove() in any bucket, so Tempus knows when its
  // merged, order-sorted queue is out of date.
  static revision = 0
  // Hands each adaptive callback a different stagger offset.
  static adaptiveCount = 0

  callbacks: CallbackEntry[] = []
  fps: number | string
  time = 0
  lastTickDate = 0
  framesCount = 0
  // Set by raf() when this bucket's callbacks should run on the current frame,
  // along with the deltaTime they should see (longer than the frame's own
  // delta for throttled buckets). The callbacks themselves are run by Tempus,
  // interleaved with every other bucket's in global `order`.
  due = false
  dueDeltaTime = 0

  // `now` is the clock time the bucket is created at, so the first deltaTime it
  // reports is measured from its creation rather than from the loop's start.
  constructor(fps: number | string = Number.POSITIVE_INFINITY, now = 0) {
    this.fps = fps
    this.lastTickDate = now
  }

  get isRelativeFps() {
    // eg: '33%'
    return typeof this.fps === 'string' && this.fps.endsWith('%')
  }

  get maxFramesCount() {
    if (!this.isRelativeFps) return 1

    // @ts-expect-error
    return Math.max(1, Math.round(100 / Number(this.fps.replace('%', ''))))
  }

  get executionTime() {
    if (this.isRelativeFps) return 0

    // @ts-expect-error
    return 1000 / this.fps
  }

  dispatch(state: TempusState) {
    this.due = true
    this.dueDeltaTime = state.deltaTime
  }

  raf(state: TempusState) {
    this.due = false
    this.time += state.deltaTime

    if (this.isRelativeFps) {
      if (this.framesCount === 0) {
        // Frame-skipped buckets report the longer delta since they last ran;
        // override on the shared state, then restore for the other buckets.
        const frameDelta = state.deltaTime
        state.deltaTime = state.time - this.lastTickDate
        this.lastTickDate = state.time
        this.dispatch(state)
        state.deltaTime = frameDelta
      }

      this.framesCount++
      this.framesCount %= this.maxFramesCount
    } else {
      if (this.fps === Number.POSITIVE_INFINITY) {
        this.dispatch(state)
      } else if (this.time >= this.executionTime) {
        this.time = this.time % this.executionTime

        // Throttled buckets report the longer delta since they last ran;
        // override on the shared state, then restore for the other buckets.
        const frameDelta = state.deltaTime
        state.deltaTime = state.time - this.lastTickDate
        this.lastTickDate = state.time
        this.dispatch(state)
        state.deltaTime = frameDelta
      }
    }
  }

  add({
    callback,
    order,
    label,
    adaptive,
  }: {
    callback: TempusCallback
    order: number
    label: string
    adaptive?: AdaptiveState
  }) {
    if (typeof callback !== 'function') {
      console.warn('Tempus.add: callback is not a function')
      return
    }

    const uid = getUID()
    // Copy-on-write (see dispatch): a callback added mid-frame must not
    // reshuffle the array the current frame is iterating.
    this.callbacks = [
      ...this.callbacks,
      {
        callback,
        order,
        uid,
        label,
        samples: [],
        active: true,
        failing: false,
        adaptive,
      },
    ].sort((a, b) => a.order - b.order)
    Framerate.revision++

    return () => this.remove(uid)
  }

  remove(uid: UID) {
    this.callbacks = this.callbacks.filter((entry) => {
      if (entry.uid !== uid) return true
      entry.active = false
      return false
    })
    Framerate.revision++
  }
}

class TempusImpl {
  framerates: Record<number | string, Framerate> = {}
  clock = new Clock()
  fps?: number
  usage = 0
  private rafId: number | undefined
  frameCount = 0

  // Every callback from every fps bucket, sorted by `order` (then by
  // registration), so `order` holds across the whole frame and not just among
  // callbacks that share an fps. Rebuilt lazily after add()/remove(); the
  // array is replaced, never mutated, so a frame in progress keeps iterating
  // a stable snapshot.
  private queue: { entry: CallbackEntry; framerate: Framerate }[] = []
  private queueRevision = Framerate.revision

  // Frame rate the per-callback `budget` is measured against. At 60fps the
  // budget is ~16.67ms; callbacks call `state.budget()` to see how much of it
  // is left and decide whether to do expensive work this frame.
  targetFps = 60

  // Called when a callback throws (or returns a promise that rejects). Every
  // callback runs in its own try/catch, so one failing callback is reported
  // here and the rest of the frame still runs. Without a handler the error is
  // passed to the global reportError(), so window.onerror and error trackers
  // see it exactly as they would an uncaught error.
  onError?: TempusErrorHandler

  private frameStartTime = performance.now()

  get frameBudget() {
    return 1000 / this.targetFps
  }

  // The single object handed to every callback each tick. Reused (not
  // reallocated) to avoid per-frame GC; `budget()` is a live method (built in
  // the constructor) so it always reflects the time left at the moment called.
  private state!: TempusState

  // Adaptive quality. `adaptiveLevel` 0 means every adaptive callback runs at
  // its requested rate; each level up runs them one frame in N+1 (bounded by
  // their own minFps floor). Thresholds are fractions of `frameBudget`.
  adaptive: TempusAdaptiveConfig = {
    high: 0.9,
    low: 0.75,
    downFrames: 6,
    upFrames: 60,
  }
  private _adaptiveLevel = 0
  // Smoothed work per frame (ms) of everything that is not adaptive.
  private adaptiveBaseLoad = 0
  // Smoothed time between frames (ms); 0 until the first measured frame.
  private adaptiveFrameInterval = 0
  private adaptiveOverFrames = 0
  private adaptiveUnderFrames = 0
  // The adaptive subset of `queue`, rebuilt with it.
  private adaptiveQueue: { entry: CallbackEntry; framerate: Framerate }[] = []

  get adaptiveLevel() {
    return this._adaptiveLevel
  }

  // patch() state
  private patched = false
  private rafQueue = new Map<number, FrameRequestCallback>()
  // The batch being flushed this frame, kept reachable so cancelAnimationFrame
  // can still drop a callback that is queued for this frame but hasn't run yet.
  private rafBatch?: Map<number, FrameRequestCallback>
  private rafHandleId = 0
  private patchedRAF?: typeof window.requestAnimationFrame
  private patchedCancelRAF?: typeof window.cancelAnimationFrame
  private flushUnsubscribe?: () => void
  // Per-absorbed-callback timing, keyed by the callback identity so a
  // self-rescheduling loop keeps one stable row across frames. The map and
  // array hold the SAME entry objects — the array stays enumerable for the
  // profiler view, the map gives O(1) identity lookup.
  private patchMeta = new WeakMap<FrameRequestCallback, PatchEntry>()
  private patchEntries: PatchEntry[] = []
  private patchAnonCount = 0
  // Last frame each absorbed loop threw on, keyed by function name or source
  // text rather than identity: a loop that passes a fresh closure to rAF every
  // frame would otherwise look like a new callback each time it fails.
  private patchFailures = new Map<string, number>()

  constructor() {
    const impl = this
    this.state = {
      time: 0,
      deltaTime: 0,
      frame: 0,
      budget() {
        return impl.frameBudget - (performance.now() - impl.frameStartTime)
      },
    }

    if (!isClient) return

    this.play()
  }

  restart() {
    if (this.rafId) {
      originalCancelRAF(this.rafId)
    }
    this.frameCount = 0

    for (const framerate of Object.values(this.framerates)) {
      framerate.framesCount = 0
      framerate.time = 0
      // Same timeline as state.time (the clock's elapsed time), which
      // clock.reset() below rewinds to 0. Not performance.now().
      framerate.lastTickDate = 0
      for (const entry of framerate.callbacks) {
        if (!entry.adaptive) continue
        entry.adaptive.tick = entry.adaptive.phase
        entry.adaptive.skippedDelta = 0
      }
    }
    // Keep the measured costs: they describe the callbacks, not the clock.
    this._adaptiveLevel = 0
    this.adaptiveOverFrames = 0
    this.adaptiveUnderFrames = 0

    this.clock.reset()
    this.play()
  }

  play() {
    if (!isClient || this.clock.isPlaying) return

    this.clock.play()
    this.rafId = originalRAF(this.raf)
  }

  pause() {
    if (!isClient || !this.rafId || !this.clock.isPlaying) return

    originalCancelRAF(this.rafId)
    this.rafId = undefined
    this.clock.pause()
  }

  get isPlaying() {
    return this.clock.isPlaying
  }

  add(
    callback: TempusCallback,
    {
      order,
      priority,
      fps = Number.POSITIVE_INFINITY,
      label = '',
      adaptive,
    }: TempusOptions = {}
  ) {
    if (!isClient) return

    // `priority` is the deprecated alias for `order`; `order` wins when both
    // are set, otherwise fall back through priority to the default 0.
    const resolvedOrder = order ?? priority ?? 0

    if (
      typeof fps === 'number' ||
      (typeof fps === 'string' && fps.endsWith('%'))
    ) {
      if (!this.framerates[fps]) {
        this.framerates[fps] = new Framerate(fps, this.clock.time)
      }
      return this.framerates[fps].add({
        callback,
        order: resolvedOrder,
        label,
        adaptive: adaptive ? createAdaptiveState(adaptive) : undefined,
      })
    }

    console.warn('Tempus.add: fps is not a number or a string ending with "%"')
  }

  // Hands an error to onError, or to the global error reporting when there is
  // no handler (or the handler itself fails).
  private handleError(error: unknown, label: string, source: 'add' | 'patch') {
    if (this.onError) {
      const handlerFailed = (handlerError: unknown) => {
        // A failing handler must not break the loop either: log its own error
        // and fall back to the default report for the original one.
        console.error('Tempus.onError threw', handlerError)
        this.reportUncaught(error, label, source)
      }

      try {
        const result: unknown = this.onError(error, { label, source })
        if (isThenable(result)) result.then(undefined, handlerFailed)
      } catch (handlerError) {
        handlerFailed(handlerError)
      }
      return
    }

    this.reportUncaught(error, label, source)
  }

  // Default report: surface the error like any uncaught one (window.onerror,
  // the `error` event, dev overlays, error trackers) without unwinding the
  // frame. console.error is the fallback where reportError doesn't exist.
  private reportUncaught(
    error: unknown,
    label: string,
    source: 'add' | 'patch'
  ) {
    if (typeof globalThis.reportError === 'function') {
      globalThis.reportError(error)
      return
    }

    console.error(
      `Tempus: ${source === 'patch' ? 'rAF ' : ''}callback${label ? ` "${label}"` : ''} threw`,
      error
    )
  }

  // A Tempus.add() callback threw or rejected. Reported once per streak: the
  // flag is cleared the next time the callback completes without an error.
  private failAdd(entry: CallbackEntry, error: unknown) {
    if (entry.failing) return
    entry.failing = true
    this.handleError(error, entry.label || entry.callback.name, 'add')
  }

  // An absorbed rAF callback threw or rejected. Absorbed loops run on every
  // frame, so a failure on the frame right after the previous one is the same
  // streak and is not reported again.
  private failPatch(callback: FrameRequestCallback, error: unknown) {
    const key = callback.name || callback.toString()
    const frame = this.frameCount
    const last = this.patchFailures.get(key)
    this.patchFailures.set(key, frame)
    if (last !== undefined && frame - last <= 1) return
    this.handleError(error, callback.name, 'patch')
  }

  private getQueue() {
    if (this.queueRevision !== Framerate.revision) {
      this.queue = Object.values(this.framerates)
        .flatMap((framerate) =>
          framerate.callbacks.map((entry) => ({ entry, framerate }))
        )
        .sort(
          (a, b) => a.entry.order - b.entry.order || a.entry.uid - b.entry.uid
        )
      this.adaptiveQueue = this.queue.filter(({ entry }) => entry.adaptive)
      this.queueRevision = Framerate.revision
    }

    return this.queue
  }

  // The rate (fps) a callback runs at when not degraded: its bucket's fps, or
  // targetFps for uncapped and relative ('50%') buckets. Deliberately not the
  // measured frame rate: that one jitters every frame and collapses exactly
  // when frames are overloaded, which would move the minFps floor around.
  private nominalFps(framerate: Framerate) {
    if (framerate.isRelativeFps) {
      return this.targetFps / framerate.maxFramesCount
    }
    const fps = framerate.fps as number
    return Number.isFinite(fps) ? Math.min(fps, this.targetFps) : this.targetFps
  }

  // Largest divisor this callback accepts before falling under its floor.
  private maxDivisor(entry: CallbackEntry, framerate: Framerate) {
    const minFps = entry.adaptive?.minFps
    if (!minFps || minFps <= 0) return ADAPTIVE_DEFAULT_MAX_DIVISOR
    return Math.max(1, Math.floor(this.nominalFps(framerate) / minFps))
  }

  // Run one frame in `divisor` due frames at the given quality level.
  private divisor(
    entry: CallbackEntry,
    framerate: Framerate,
    level = this._adaptiveLevel
  ) {
    if (!entry.adaptive) return 1
    return Math.min(level + 1, this.maxDivisor(entry, framerate))
  }

  // Fraction of frames on which a bucket is due: 1 for uncapped buckets, 1/N
  // for relative ones, and for fps buckets the share of actual frames they
  // land on (a 30fps bucket is due on half the frames of a 60fps loop).
  private dueRate(framerate: Framerate) {
    if (framerate.isRelativeFps) return 1 / framerate.maxFramesCount
    const fps = framerate.fps as number
    if (!Number.isFinite(fps)) return 1
    const interval = this.adaptiveFrameInterval || this.frameBudget
    return Math.min(1, (fps * interval) / 1000)
  }

  // Estimated average work per frame (ms) at a given level: the non-adaptive
  // load plus each adaptive callback's run cost, spread over how often it
  // would run at that level.
  private projectLoad(level: number) {
    let load = this.adaptiveBaseLoad
    for (const { entry, framerate } of this.adaptiveQueue) {
      load +=
        (entry.adaptive!.cost * this.dueRate(framerate)) /
        this.divisor(entry, framerate, level)
    }
    return load
  }

  // Hysteresis controller. Both decisions use the same estimate of the load at
  // a given level (projectLoad), never the raw work of recent frames: degraded
  // callbacks make that alternate between heavy and light frames, and it lags
  // behind a level change. Step down after `downFrames` consecutive frames
  // where the estimate for the current level is above `high`; step back up
  // after `upFrames` consecutive frames where the estimate for the level above
  // is below `low`. The gap between the two is what stops it from flapping.
  private updateAdaptive(
    work: number,
    adaptiveWork: number,
    deltaTime: number
  ) {
    const budget = this.frameBudget
    const slack = budget / 2

    // Measured every frame, even with no adaptive callback registered, so the
    // estimates are current the moment one is added.
    this.adaptiveBaseLoad = smooth(
      this.adaptiveBaseLoad,
      work - adaptiveWork,
      slack
    )
    if (deltaTime) {
      this.adaptiveFrameInterval = smooth(
        this.adaptiveFrameInterval || budget,
        deltaTime,
        slack
      )
    }

    // Refresh `adaptiveQueue` in case callbacks were added or removed.
    this.getQueue()

    let maxLevel = 0
    for (const { entry, framerate } of this.adaptiveQueue) {
      maxLevel = Math.max(maxLevel, this.maxDivisor(entry, framerate) - 1)
    }
    if (this._adaptiveLevel > maxLevel) this._adaptiveLevel = maxLevel
    if (maxLevel === 0) {
      this.adaptiveOverFrames = 0
      this.adaptiveUnderFrames = 0
      return
    }

    const { high, low, downFrames, upFrames } = this.adaptive

    if (
      this._adaptiveLevel < maxLevel &&
      this.projectLoad(this._adaptiveLevel) > budget * high
    ) {
      this.adaptiveUnderFrames = 0
      if (++this.adaptiveOverFrames >= downFrames) {
        this._adaptiveLevel++
        this.adaptiveOverFrames = 0
      }
      return
    }
    this.adaptiveOverFrames = 0

    if (
      this._adaptiveLevel > 0 &&
      this.projectLoad(this._adaptiveLevel - 1) < budget * low
    ) {
      if (++this.adaptiveUnderFrames >= upFrames) {
        this._adaptiveLevel--
        this.adaptiveUnderFrames = 0
      }
    } else {
      this.adaptiveUnderFrames = 0
    }
  }

  private raf = (browserElapsed: number) => {
    if (!isClient) return

    // Queue the next frame BEFORE running callbacks, so that:
    // - pause() / restart() called from inside a callback cancel the frame
    //   that is actually pending (rather than the one already running, which
    //   left the loop alive and let a later play() start a second loop);
    // - nothing that throws in here can take the loop down with it. Callbacks
    //   are caught one by one below (see handleError), so this only matters
    //   for errors outside of them.
    this.rafId = originalRAF(this.raf)

    this.clock.update(browserElapsed)

    const elapsed = this.clock.time
    const deltaTime = this.clock.deltaTime

    // deltaTime is 0 on the first frame and on the first frame after play();
    // keep the previous reading rather than reporting Infinity.
    if (deltaTime) {
      this.fps = 1000 / deltaTime
    }
    this.frameStartTime = performance.now()

    this.state.time = elapsed
    this.state.deltaTime = deltaTime
    this.state.frame = this.frameCount

    let adaptiveWork = 0

    const duration = stopwatch(() => {
      // First let each fps bucket decide whether it is due this frame...
      for (const framerate of Object.values(this.framerates)) {
        framerate.raf(this.state)
      }

      // ...then run the due callbacks of all buckets in one pass, in `order`.
      for (const { entry, framerate } of this.getQueue()) {
        // Skip buckets throttled out of this frame, and callbacks that were
        // unsubscribed earlier in this same frame.
        if (!framerate.due || !entry.active) continue

        const adaptive = entry.adaptive
        if (adaptive) {
          // Degraded: skip this due frame and carry its delta forward.
          if (adaptive.tick++ % this.divisor(entry, framerate) !== 0) {
            adaptive.skippedDelta += framerate.dueDeltaTime
            continue
          }
          this.state.deltaTime = framerate.dueDeltaTime + adaptive.skippedDelta
          adaptive.skippedDelta = 0
        } else {
          this.state.deltaTime = framerate.dueDeltaTime
        }

        // Timed by hand rather than with stopwatch() so the error is reported
        // after the sample is taken: time spent in onError is not the
        // callback's cost.
        let result: unknown
        let error: unknown
        let threw = false
        const start = performance.now()
        try {
          result = entry.callback(this.state)
        } catch (thrown) {
          error = thrown
          threw = true
        }
        const duration = performance.now() - start
        pushSample(entry.samples, duration)

        if (adaptive) {
          adaptive.cost = smooth(adaptive.cost, duration, this.frameBudget / 2)
          adaptiveWork += duration
        }

        if (threw) {
          this.failAdd(entry, error)
        } else if (isThenable(result)) {
          // async callback: its rejection is an error too.
          result.then(
            () => {
              entry.failing = false
            },
            (rejection) => this.failAdd(entry, rejection)
          )
        } else {
          entry.failing = false
        }
      }

      this.state.deltaTime = deltaTime
    })

    if (deltaTime) {
      this.usage = duration / deltaTime
    }

    this.updateAdaptive(duration, adaptiveWork, deltaTime)

    this.frameCount++
  }

  patch() {
    if (!isClient || this.patched) return
    this.patched = true

    // A single Tempus subscription drains the rAF queue once per frame.
    // Every patched rAF callback is absorbed — no detection, no string
    // matching, so minified/third-party/arrow/bound loops all work.
    this.flushUnsubscribe = this.add(
      () => {
        if (this.rafQueue.size === 0) return

        // Snapshot then clear: callbacks that re-register during the flush
        // run NEXT frame, matching native one-shot rAF semantics (so a tight
        // requestAnimationFrame(loop) doesn't recurse synchronously forever).
        // Swapping the map (rather than copying it) keeps the batch cancellable:
        // Map iteration is live, so an entry deleted by cancelAnimationFrame
        // before its turn is skipped, as the browser does.
        const batch = this.rafQueue
        this.rafQueue = new Map()
        this.rafBatch = batch

        // Pass a performance.now()-comparable timestamp, as the browser does.
        const now = performance.now()
        const frame = this.frameCount
        for (const callback of batch.values()) {
          // Time each absorbed loop individually and attribute it to a stable
          // row keyed by callback identity, so tempus/profiler can break the
          // single shim slot back down into per-loop cost.
          let meta = this.patchMeta.get(callback)
          if (!meta) {
            meta = {
              callback,
              label: callback.name || `anonymous#${++this.patchAnonCount}`,
              samples: [],
              lastFrame: frame,
            }
            this.patchMeta.set(callback, meta)
            this.patchEntries.push(meta)
          }

          let result: unknown
          let error: unknown
          let threw = false
          const start = performance.now()
          try {
            result = callback(now)
          } catch (thrown) {
            error = thrown
            threw = true
          }
          pushSample(meta.samples, performance.now() - start)
          meta.lastFrame = frame

          if (threw) {
            this.failPatch(callback, error)
          } else if (isThenable(result)) {
            result.then(undefined, (rejection) =>
              this.failPatch(callback, rejection)
            )
          }
        }

        this.rafBatch = undefined
        this.prunePatchEntries(frame)
      },
      { label: 'tempus' }
    )

    this.patchedRAF = ((callback: FrameRequestCallback): number => {
      const id = ++this.rafHandleId
      this.rafQueue.set(id, callback)
      return id
    }) as typeof window.requestAnimationFrame
    window.requestAnimationFrame = this.patchedRAF

    this.patchedCancelRAF = ((handle: number): void => {
      this.rafQueue.delete(handle)
      this.rafBatch?.delete(handle)
    }) as typeof window.cancelAnimationFrame
    window.cancelAnimationFrame = this.patchedCancelRAF
  }

  unpatch() {
    if (!isClient || !this.patched) return

    // Only restore if nobody else re-patched on top of us, otherwise we'd
    // clobber their wrapper.
    if (window.requestAnimationFrame === this.patchedRAF) {
      window.requestAnimationFrame = originalRAF
    }
    if (window.cancelAnimationFrame === this.patchedCancelRAF) {
      window.cancelAnimationFrame = originalCancelRAF
    }

    this.flushUnsubscribe?.()
    this.flushUnsubscribe = undefined

    // Hand callbacks that are still waiting for their frame back to the
    // native rAF. Dropping them would silently kill every loop that was
    // absorbed while patched (they only reschedule themselves when they run).
    for (const callback of this.rafQueue.values()) {
      originalRAF(callback)
    }
    this.rafQueue.clear()
    this.patchedRAF = undefined
    this.patchedCancelRAF = undefined
    this.patchMeta = new WeakMap()
    this.patchEntries = []
    this.patchAnonCount = 0
    this.patchFailures.clear()
    this.patched = false
  }

  // Drop rows for loops that stopped rescheduling, so they fall off the
  // profiler view instead of lingering as stale 0ms entries.
  private prunePatchEntries(frame: number) {
    for (let i = this.patchEntries.length - 1; i >= 0; i--) {
      const entry = this.patchEntries[i]!
      if (frame - entry.lastFrame > PATCH_STALE_FRAMES) {
        this.patchMeta.delete(entry.callback)
        this.patchEntries.splice(i, 1)
      }
    }
  }

  // Unified timing snapshot for tempus/profiler: every Tempus.add() callback and
  // every loop absorbed by Tempus.patch(), normalized to one shape. Samples
  // are copied so consumers can't mutate live state.
  inspect(): TempusCallbackInfo[] {
    // In execution order.
    const added = this.getQueue().map(({ entry, framerate }) => ({
      label: entry.label,
      samples: entry.samples.slice(),
      order: entry.order,
      fps: framerate.fps,
      source: 'add' as const,
      ...(entry.adaptive && {
        divisor: this.divisor(entry, framerate),
      }),
    }))

    // Absorbed loops all run inside the single shim slot: every frame, never
    // skipped, no individual order.
    const patched = this.patchEntries.map((entry) => ({
      label: entry.label,
      samples: entry.samples.slice(),
      order: 0,
      fps: Number.POSITIVE_INFINITY,
      source: 'patch' as const,
    }))

    return [...added, ...patched]
  }
}

const Tempus = new TempusImpl()

export { Tempus }
