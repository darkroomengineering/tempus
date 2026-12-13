# Tempus

[![TEMPUS](https://assets.darkroom.engineering/tempus/banner.gif)](https://github.com/darkroomengineering/tempus)

## Introduction

`tempus` means time in Latin, this package is a lightweight, high-performance animation frame manager for JavaScript applications.

## Packages

- [tempus](./README.md) — core loop
- [tempus/react](./packages/react/README.md) — React bindings (`useTempus`, `ReactTempus`)
- [tempus/profiler](#profiler-overlay) — live frame-budget overlay

## Features

- **One shared rAF loop** — merges every requestAnimationFrame call into a single loop to cut per-frame overhead
- **Explicit ordering** — run animations in an explicit order each frame instead of registration order
- **Custom frame rates** — throttle callbacks to a target FPS (absolute like `30`, or relative like `'50%'`) independent of the display refresh
- **Frame budget** — every callback gets `state.budget()` (ms left this frame) to gracefully skip or chunk work
- **Playback control** — `play()`, `pause()` and `restart()` the whole loop at once
- **rAF patching** — `patch()` absorbs every native `requestAnimationFrame` (including third-party and minified loops) into the shared loop
- **Live profiler overlay** — `tempus/profiler` draws a real-time timeline of how each callback fills the frame budget
- **Introspection** — `Tempus.inspect()` exposes per-callback timing for added and patched loops alike
- **Library-friendly** — drop-in compatible with GSAP, Lenis, and other animation tools
- **Zero dependencies** — no external packages, nothing extra to audit
- **~1KB gzipped** — a negligible footprint for a core primitive

## Installation

using package manager

```bash
npm install tempus
```

```js
import Tempus from 'tempus'
```

using script tag

```html
<script src="https://unpkg.com/tempus@1.0.0/dist/tempus.min.js"></script> 
```

## Basic Usage

```javascript
import Tempus from "tempus"

// Simple animation at maximum FPS.
// Every callback receives a single `state` object:
// { time, deltaTime, frame, budget }
function animate({ time, deltaTime, frame, budget }) {
  console.log('frame', time, deltaTime)
}

Tempus.add(animate)
```

### Cleanup
```javascript
const unsubscribe = Tempus.add(animate)

unsubscribe()
```

### Playback Control

```javascript
Tempus.pause() // no rafs will be called
Tempus.play() // resume
Tempus.restart() // set clock elapsed time to 0
```

### React

See [tempus/react](./packages/react/README.md)

## Advanced Usage

### Custom Frame Rates

```javascript
Tempus.add(animate, { 
  fps: 30 // Will run at 30 FPS
})

Tempus.add(animate, { 
  fps: '50%' // Will run at 50% of the system's FPS
})
```

### Order System

`order` is a sort key for execution within a frame — lower runs first, exactly like CSS `order`. Default is `0`; negative values run before it, positive after.

`——[-Infinity]——[0]——[Infinity]——> execution order`


#### Input
```javascript
// Default order: 0 (runs second)
Tempus.add(() => console.log('animate'))

// Order: 1 (runs third)
Tempus.add(() => console.log('render'), { order: 1 })

// Order: -1 (runs first)
Tempus.add(() => console.log('scroll'), { order: -1 })
```
#### Output

```
scroll
animate
render
```

### Idle Pattern (frame budget)

`state.budget()` returns the milliseconds left in the current frame before it exceeds the budget (`1000 / Tempus.targetFps`, default 60fps ≈ 16.67ms). It's the live equivalent of `requestIdleCallback`'s `timeRemaining()`, so you can gate optional or expensive work and avoid blocking the main thread:

```javascript
// run only when there's spare frame time left
Tempus.add(({ budget }) => {
  if (budget() > 0) doExpensiveWork()
})

// or chew through work in chunks until the budget runs out.
// budget() is live, so calling it again inside the loop reflects time already spent.
Tempus.add((state) => {
  while (state.budget() > 0) {
    doChunkOfWork()
  }
})
```

Tune the target with `Tempus.targetFps` (default `60`). Note this is *frame-budget* idle — leftover time before the frame is over budget — not the browser's true post-paint idle. For genuine background work, prefer native `requestIdleCallback`.

### Adaptive Quality

Mark low-priority work with `adaptive` and Tempus degrades it for you when frames run over budget. It runs that callback every 2nd, 3rd or 4th frame it is due, then restores the full rate once there is headroom again. Other callbacks are never touched.

```javascript
// critical: always every frame
Tempus.add(scroll)

// decorative: may drop to a quarter of its rate under load
Tempus.add(particles, { adaptive: true })

// or set the floor yourself
Tempus.add(background, { adaptive: { minFps: 30 } })
```

`deltaTime` covers the whole time since the callback last ran, so motion integrated with it stays correct, just choppier. When several adaptive callbacks are degraded they take turns, so their work is spread across frames instead of landing on the same one.

Tempus estimates the average work per frame at each level from the measured cost of every callback. It steps down after a few frames where the estimate for the current level is above `high`, and steps back up only after many frames where the estimate for the level above stays under `low`, so it doesn't flap between levels. A single long frame (a GC pause, a shader compile) is not enough to degrade. Read the current level from `Tempus.adaptiveLevel`, and tune it with `Tempus.adaptive` (defaults `{ high: 0.9, low: 0.75, downFrames: 6, upFrames: 60 }`, thresholds as fractions of the frame budget).

Two things to know: it only measures work run through Tempus, not the browser's own rendering, and `minFps` is worked out against `Tempus.targetFps` for uncapped callbacks, so set `targetFps` to your display's rate if you target more than 60fps.

### Ping Pong Technique

`ping` and `pong` will alternate between each frame, but never during the same frame

```javascript
Tempus.add(({ frame }) => {
  if (frame % 2 === 0) {
    console.log('ping')
  } else {
    console.log('pong')
  }
})
```

### Global RAF Patching

```javascript
// Patch native requestAnimationFrame across all your app
Tempus.patch()
// Now any requestAnimationFrame recursive calls will use Tempus

// Restore the original requestAnimationFrame when you're done
Tempus.unpatch()
```

Patching absorbs **every** native `requestAnimationFrame` call — including loops inside third-party and minified libraries — into the single shared loop, with no name detection or string matching. Re-registering callbacks run on the next frame (matching native one-shot rAF semantics), and a throwing callback is caught and reported (see [Error Handling](#error-handling)) so it can't take down the rest of the frame.

### Error Handling

Every callback runs in its own `try/catch`, so one that throws doesn't stop the callbacks after it in the same frame. By default the error is passed to the global [`reportError()`](https://developer.mozilla.org/en-US/docs/Web/API/Window/reportError), so it shows up exactly like an uncaught error: in the console, in `window.onerror`, and in error trackers such as Sentry. Set `Tempus.onError` to handle errors yourself instead:

```js
Tempus.onError = (error, { label, source }) => {
  Sentry.captureException(error, { tags: { tempus: label, source } })
}
```

- `label` is the callback's `label`, falling back to its function name. For loops absorbed by `patch()` it is the function name. It is `''` when there is neither.
- `source` is `'add'` or `'patch'`.
- A callback that keeps failing is reported **once**, not on every frame. It is reported again if it runs cleanly and then fails again.
- `async` callbacks are covered too: a returned promise that rejects is reported the same way.
- If `onError` itself throws or rejects, that is logged and the original error falls back to the default report.

### Labelling Callbacks

Give a callback a `label` so it's easy to identify in the [profiler overlay](#profiler-overlay) and in `Tempus.inspect()`:

```javascript
Tempus.add(animate, { label: 'hero-parallax' })
```

### Profiler Overlay

`tempus/profiler` mounts a live, draggable overlay that visualises how a single frame is composed. It lays every callback — both `Tempus.add()` callbacks and loops absorbed by `Tempus.patch()` — end-to-end on a timeline whose full width is the per-frame budget (`1000 / Tempus.targetFps`), so you can watch the frame fill up and overflow in real time.

```javascript
import { profiler } from 'tempus/profiler'

const overlay = profiler({
  corner: 'top-left', // 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
  fps: 5,             // overlay refresh rate (the measurements it shows are unaffected)
  container: document.body, // mount target
})

// later
overlay.destroy()
```

The panel shows live FPS and budget usage in its header, a colour-coded timeline (throttled callbacks are hatched, the over-budget region is highlighted in red), and a per-callback legend with its `order`, target FPS and average cost. Click the header to collapse it, drag it to reposition, or use the play/pause button to start and stop the whole loop. It's SSR-safe — on the server `profiler()` returns a no-op handle.

### Introspection

`Tempus.inspect()` returns a normalized timing snapshot of every active callback — added and patched alike — which is what powers the profiler overlay:

```javascript
Tempus.inspect()
// [{ label, samples, order, fps, source: 'add' | 'patch' }, ...]
```

## Integration Examples

### With Lenis Smooth Scroll
```javascript
// lenis.raf expects a time in ms, so pull it off the state object
Tempus.add(({ time }) => lenis.raf(time))
```

### With GSAP
```javascript
// Remove GSAP's internal RAF
gsap.ticker.remove(gsap.updateRoot)

// Add to Tempus
Tempus.add(({ time }) => {
  gsap.updateRoot(time / 1000)
})
```

### With Three.js
```javascript
Tempus.add(() => {
  renderer.render(scene, camera)
}, { order: 1 })
// the render will happen after other rafs
// so it can be synched with lenis for instance
```

## API Reference

### Tempus.add(callback, options)

Adds an animation callback to the loop.

- **callback**: `(state: TempusState) => void`, where `TempusState` is:
  - `time`: `number` - Elapsed time in ms since the loop started
  - `deltaTime`: `number` - Time in ms since this callback's previous run
  - `frame`: `number` - Frame counter
  - `budget`: `() => number` - Call it for the ms left in the current frame before exceeding the budget (live)
- **options**:
  - `order`: `number` (default: 0) - Sort key for execution order; lower runs first (like CSS `order`)
  - `priority`: `number` - **Deprecated** alias for `order`
  - `fps`: `number | string` (default: Infinity) - Target frame rate. A number throttles to that absolute FPS; a string like `'50%'` runs at a fraction of the system frame rate
  - `label`: `string` - Optional name shown in `Tempus.inspect()` and the profiler overlay
  - `adaptive`: `boolean | { minFps?: number }` - Let Tempus lower this callback's rate when frames run over budget (see [Adaptive Quality](#adaptive-quality))
- **Returns**: `() => void` - Unsubscribe function

### Tempus.play()

Starts (or resumes) the loop. The loop auto-starts on the client when Tempus is imported.

### Tempus.pause()

Stops the loop; no callbacks run until `play()` is called.

### Tempus.restart()

Resets the clock's elapsed time to `0` and resumes the loop.

### Tempus.isPlaying

`boolean` - Whether the loop is currently running.

### Tempus.targetFps

`number` (default: `60`). The frame rate `state.budget()` is measured against — the budget per frame is `1000 / Tempus.targetFps` ms.

### Tempus.adaptive

`{ high, low, downFrames, upFrames }` - Tuning for adaptive quality. `high` and `low` are fractions of the frame budget.

### Tempus.adaptiveLevel

`number` (read-only) - Current adaptive quality level. `0` means every adaptive callback runs at its full rate.

### Tempus.fps

`number` - The live measured frame rate (`1000 / deltaTime`) of the most recent frame.

### Tempus.usage

`number` - Fraction of the last frame's delta spent inside Tempus callbacks (`duration / deltaTime`).

### Tempus.onError

`(error, { label, source }) => void` - Called when a callback throws or returns a promise that rejects, once per failure streak. Unset by default, in which case errors go to the global `reportError()`. See [Error Handling](#error-handling).

### Tempus.inspect()

Returns a `TempusCallbackInfo[]` timing snapshot of every active callback (both `Tempus.add()` callbacks and loops absorbed by `patch()`):

- `label`: `string`
- `samples`: `number[]` - recent per-frame durations in ms
- `order`: `number`
- `fps`: `number | string`
- `source`: `'add' | 'patch'`

### Tempus.patch()

Patches the native `requestAnimationFrame` to route every call through Tempus's single loop.

### Tempus.unpatch()

Restores the original native `requestAnimationFrame` and `cancelAnimationFrame`. Callbacks still waiting for their frame are handed back to the native `requestAnimationFrame`, so loops absorbed while patched keep running.

### profiler(options)

`import { profiler } from 'tempus/profiler'` — mounts the live frame-budget overlay and returns a `{ element, destroy }` handle.

- **options**:
  - `corner`: `'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'` (default: `'top-left'`) - where to pin the panel
  - `fps`: `number` (default: `5`) - overlay refresh rate
  - `container`: `HTMLElement` (default: `document.body`) - mount target

## Migrating to v1

v1 changes what a callback receives. Callbacks used to get positional arguments; they now get a single `state` object.

```javascript
// before (0.x and 1.0.0-dev.17 or earlier)
Tempus.add((time, deltaTime, frameCount) => {
  lenis.raf(time)
})

// v1
Tempus.add(({ time, deltaTime, frame }) => {
  lenis.raf(time)
})
```

Nothing throws if you forget to update a callback: the first parameter is simply the `state` object instead of a number, and code that forwards it (`lenis.raf(time)`, `gsap.updateRoot(time / 1000)`) silently stops working. If an animation froze right after upgrading, check your callback signatures first.

Other changes:

- `frameCount` is now `state.frame`.
- The `priority` option is renamed to `order`. `priority` still works as a deprecated alias.
- The numeric `idle` option is gone. Use [`state.budget()`](#idle-pattern-frame-budget) to gate work on the time left in the frame.
- `useTempus` callbacks receive the same `state` object.

## Best Practices

- Order callbacks deliberately: things others depend on (like scroll) should run first — give them a lower `order` (e.g. `-1`)
- Clean up animations when they're no longer needed
- Consider using specific FPS for non-critical animations to improve performance (e.g: collisions)
- Gate optional or expensive work on `state.budget()` so it yields when the frame is full
- Use Ping Pong technique for heavy computations running concurrently

## AI Assistants

This repo ships two skills for coding assistants:

- [`tempus`](./skills/tempus/SKILL.md) teaches how to set up Tempus, order callbacks, and wire Lenis, GSAP and Three.js to the shared loop.
- [`tempus-raf-audit`](./skills/tempus-raf-audit/SKILL.md) audits a site's `requestAnimationFrame` usage: it finds every loop, moves them onto Tempus, cuts the work each frame does (off-screen loops, throttling with `fps`, layout reads, `budget()`), and measures before and after with `Tempus.inspect()` and `tempus/profiler`.

Install them with:

- **Claude Code**: `/plugin marketplace add darkroomengineering/tempus`, then `/plugin install tempus@darkroom-engineering`.
- **Codex and ChatGPT**: the repo is a plugin marketplace. Add it with `codex plugin marketplace add darkroomengineering/tempus`, then install the `tempus` plugin.
- **Other agents** (Cursor, and anything that reads Agent Skills): copy the folders under `skills/` into the agent's skills folder.

## License

MIT © [darkroom.engineering](https://github.com/darkroomengineering)

# Shoutout

Thank you to [Keith Cirkel](https://github.com/keithamus) for having transfered us the npm package name 🙏.