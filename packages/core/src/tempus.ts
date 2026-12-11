// Infinity = max FPS (system default)

import { version } from '../../../package.json'
import Clock from './clock'
import type {
  TempusAdaptiveConfig,
  TempusCallback,
  TempusCallbackInfo,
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
  // How many due frames were skipped since the callback last ran.
  skipped: number
  // deltaTime accumulated over skipped frames, so the callback sees the full
  // time since it last ran rather than a single frame's delta.
  skippedDelta: number
  // Smoothed cost (ms) of one run, used to project the load if it were to run
  // more often again (see TempusImpl.projectLoad).
  cost: number
}

// Default floor when `adaptive: true` has no `minFps`: never run less than
// once every this many due frames (60fps -> 15fps).
const ADAPTIVE_DEFAULT_MAX_DIVISOR = 4

// Smoothing factor for the load averages driving adaptive quality.
const ADAPTIVE_EMA = 0.2

type CallbackEntry = {
  callback: TempusCallback
  order: number
  uid: UID
  label: string
  samples: number[]
  // Cleared by remove() so a callback unsubscribed mid-frame is skipped even
  // though the frame is still iterating the array it used to be in.
  active: boolean
  adaptive?: AdaptiveState
}

class Framerate {
  // Bumped on every add()/remove() in any bucket, so Tempus knows when its
  // merged, order-sorted queue is out of date.
  static revision = 0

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
      { callback, order, uid, label, samples: [], active: true, adaptive },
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
    low: 0.6,
    downFrames: 6,
    upFrames: 60,
  }
  private _adaptiveLevel = 0
  private adaptiveLoad = 0
  private adaptiveBaseLoad = 0
  private adaptiveOverFrames = 0
  private adaptiveUnderFrames = 0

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
        entry.adaptive.skipped = 0
        entry.adaptive.skippedDelta = 0
      }
    }
    this.resetAdaptive()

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
        adaptive: adaptive
          ? {
              minFps:
                typeof adaptive === 'object' ? adaptive.minFps : undefined,
              skipped: 0,
              skippedDelta: 0,
              cost: 0,
            }
          : undefined,
      })
    }

    console.warn('Tempus.add: fps is not a number or a string ending with "%"')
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
      this.queueRevision = Framerate.revision
    }

    return this.queue
  }

  // The rate (fps) a callback runs at when not degraded: its bucket's fps, or
  // the display rate for uncapped and relative ('50%') buckets. The display
  // rate is never taken below targetFps: the measured rate collapses exactly
  // when frames are overloaded, which would wrongly loosen the minFps floor.
  private nominalFps(framerate: Framerate) {
    const display = Math.max(this.targetFps, this.fps ?? 0)
    if (framerate.isRelativeFps) return display / framerate.maxFramesCount
    const fps = framerate.fps as number
    return Number.isFinite(fps) ? Math.min(fps, display) : display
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

  // Estimated per-frame work (ms) at a given level: the non-adaptive load plus
  // each adaptive callback's run cost spread over its divisor at that level.
  private projectLoad(level: number) {
    let load = this.adaptiveBaseLoad
    for (const { entry, framerate } of this.getQueue()) {
      if (!entry.adaptive || !entry.active) continue
      load += entry.adaptive.cost / this.divisor(entry, framerate, level)
    }
    return load
  }

  private resetAdaptive() {
    this._adaptiveLevel = 0
    this.adaptiveLoad = 0
    this.adaptiveBaseLoad = 0
    this.adaptiveOverFrames = 0
    this.adaptiveUnderFrames = 0
  }

  // Hysteresis controller: step down one level after `downFrames` consecutive
  // frames whose smoothed load is above `high`, step back up only after
  // `upFrames` consecutive frames where the *projected* load one level up is
  // below `low`. Projecting (rather than reading the current, already-reduced
  // load) is what stops it from flapping between two levels.
  private updateAdaptive(work: number, adaptiveWork: number) {
    let maxLevel = 0
    for (const { entry, framerate } of this.getQueue()) {
      if (!entry.adaptive || !entry.active) continue
      maxLevel = Math.max(maxLevel, this.maxDivisor(entry, framerate) - 1)
    }
    if (maxLevel === 0) {
      if (this._adaptiveLevel) this.resetAdaptive()
      return
    }
    if (this._adaptiveLevel > maxLevel) this._adaptiveLevel = maxLevel

    this.adaptiveLoad += (work - this.adaptiveLoad) * ADAPTIVE_EMA
    this.adaptiveBaseLoad +=
      (work - adaptiveWork - this.adaptiveBaseLoad) * ADAPTIVE_EMA

    const budget = this.frameBudget
    const { high, low, downFrames, upFrames } = this.adaptive

    if (this.adaptiveLoad > budget * high && this._adaptiveLevel < maxLevel) {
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
        // Restart the smoothed load from the projection for the new level,
        // so the next decision isn't based on the cheaper, degraded frames.
        this.adaptiveLoad = this.projectLoad(this._adaptiveLevel)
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
    // - a callback that throws can't take the whole loop down with it. The
    //   error still surfaces, but the next frame is already scheduled.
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
          if (adaptive.skipped + 1 < this.divisor(entry, framerate)) {
            adaptive.skipped++
            adaptive.skippedDelta += framerate.dueDeltaTime
            continue
          }
          this.state.deltaTime = framerate.dueDeltaTime + adaptive.skippedDelta
          adaptive.skipped = 0
          adaptive.skippedDelta = 0
        } else {
          this.state.deltaTime = framerate.dueDeltaTime
        }

        const duration = stopwatch(() => {
          entry.callback(this.state)
        })

        pushSample(entry.samples, duration)

        if (adaptive) {
          adaptive.cost = adaptive.cost
            ? adaptive.cost + (duration - adaptive.cost) * ADAPTIVE_EMA
            : duration
          adaptiveWork += duration
        }
      }

      this.state.deltaTime = deltaTime
    })

    if (deltaTime) {
      this.usage = duration / deltaTime
    }

    this.updateAdaptive(duration, adaptiveWork)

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

          const duration = stopwatch(() => {
            try {
              callback(now)
            } catch (error) {
              console.error('Tempus.patch: rAF callback threw', error)
            }
          })

          pushSample(meta.samples, duration)
          meta.lastFrame = frame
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
