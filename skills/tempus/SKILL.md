---
name: tempus
description: Set up and use Tempus (npm package `tempus`), Darkroom Engineering's single requestAnimationFrame loop. Use when adding Tempus to a project, wiring Lenis, GSAP, Three.js or React Three Fiber to one shared loop, writing `Tempus.add` or `useTempus` callbacks, migrating from Tempus 0.x, or debugging frame order, jank or dropped frames in an app that uses Tempus.
---

# Tempus

Tempus merges every `requestAnimationFrame` (rAF) in an app into one loop and runs callbacks in an explicit `order`. It is about 1KB gzipped, has no dependencies, and is safe to import during SSR (everything is a no-op on the server).

- Package: `tempus` (core), `tempus/react` (React bindings), `tempus/profiler` (frame-budget overlay)
- Repo and full docs: https://github.com/darkroomengineering/tempus
- This skill targets Tempus v1. Check the installed version in `package.json` before writing code. If it is `0.x` or `1.0.0-dev.17` or older, read "Migrating from 0.x" below.

## The rules

Follow these in every project that uses Tempus.

1. **One loop for the whole app.** Do not call `requestAnimationFrame` yourself, and do not let libraries run their own loop. Register work with `Tempus.add` (or `useTempus` in React). For third-party code that calls rAF and can't be configured, call `Tempus.patch()` (or render `<ReactTempus />` once) so those calls join the shared loop.
2. **Order callbacks with `order`.** Lower runs first, like CSS `order`. The default is `0`. Use this layout unless the project already has its own:
   - `-1`: Lenis (smooth scroll). Anything that reads the scroll position must run after it.
   - `0`: animations, GSAP, scroll-linked effects, physics.
   - `1`: rendering (Three.js `renderer.render`, R3F `advance`, canvas draws).
   The option used to be called `priority`. It still works as a deprecated alias, but write `order` in new code.
3. **No layout reads inside frame callbacks.** Never call `getBoundingClientRect`, `offsetTop`, `offsetWidth`, `clientHeight`, `scrollHeight`, `getComputedStyle` or anything else that forces layout inside a Tempus callback. Measure once on mount and again on resize (`ResizeObserver`, or Lenis's dimensions), cache the numbers, and only read the cache in the callback. Inside the loop, write styles (prefer `transform` and `opacity`) and read from JavaScript state such as `lenis.scroll`.
4. **Clean up.** `Tempus.add` returns an unsubscribe function. Call it when the component, view or effect goes away. `useTempus` does this for you on unmount.

## Install

```bash
npm install tempus
```

```js
import Tempus from 'tempus'
```

The loop starts by itself on the client when the module is imported. There is nothing to initialise.

## Core API

```js
import Tempus from 'tempus'

const unsubscribe = Tempus.add(
  ({ time, deltaTime, frame, budget }) => {
    // time: ms since the loop started
    // deltaTime: ms since this callback last ran
    // frame: frame counter
    // budget(): ms left in this frame before it goes over budget
  },
  {
    order: 0,          // lower runs first
    fps: Infinity,     // throttle: a number (30) or a share of the display rate ('50%')
    label: 'my-loop',  // shown in the profiler and Tempus.inspect()
  }
)

unsubscribe()
```

Other members: `Tempus.play()`, `Tempus.pause()`, `Tempus.restart()`, `Tempus.isPlaying`, `Tempus.targetFps` (default `60`, sets what `budget()` measures against), `Tempus.fps` (measured), `Tempus.usage`, `Tempus.inspect()`, `Tempus.patch()`, `Tempus.unpatch()`, `Tempus.onError`.

Errors: every callback runs in its own `try/catch`, so one that throws (or an `async` one that rejects) doesn't stop the rest of the frame. By default the error goes to the global `reportError()`, like any uncaught error. To handle it yourself, set `Tempus.onError = (error, { label, source }) => {}` (`source` is `'add'` or `'patch'`); don't wrap each callback in its own `try/catch`. A callback that keeps failing is reported once, not every frame.

## React

```tsx
'use client'
import { useTempus } from 'tempus/react'

function Spinner() {
  const ref = useRef<HTMLDivElement>(null)

  useTempus(({ time }) => {
    if (ref.current) ref.current.style.transform = `rotate(${time * 0.1}deg)`
  }, { label: 'spinner' })

  return <div ref={ref} />
}
```

- `useTempus(callback, options)` takes the same options as `Tempus.add` and removes the callback on unmount.
- The latest callback is always used without resubscribing, so it can close over state. Don't wrap it in `useCallback`, and inline option objects are fine.
- Animate through refs and direct style writes. Calling `setState` every frame re-renders the component 60+ times a second.
- `<ReactTempus />` calls `Tempus.patch()` while mounted (pass `patch={false}` to turn that off). Render it once, near the root. Don't render it in many components.

## Setting up Tempus in a fresh Next.js app (App Router)

Use this when asked to "set up Tempus" in Next.js. Add only the integrations the project uses.

1. Install: `npm install tempus` (plus `lenis` and `gsap` if the project wants smooth scroll or GSAP).
2. Create one client component that owns the loop wiring, for example `app/tempus-provider.tsx` (or `components/tempus-provider.tsx` if the project keeps components there):

```tsx
'use client'

import { ReactLenis, type LenisRef } from 'lenis/react'
import { useEffect, useRef, type ReactNode } from 'react'
import { ReactTempus, useTempus } from 'tempus/react'

export function TempusProvider({ children }: { children: ReactNode }) {
  const lenisRef = useRef<LenisRef>(null)

  // Lenis first, so everything after it sees this frame's scroll position.
  useTempus(({ time }) => {
    lenisRef.current?.lenis?.raf(time)
  }, { order: -1, label: 'lenis' })

  return (
    <>
      {/* Absorb rAF calls from third-party code into the same loop */}
      <ReactTempus patch />
      {/* ReactLenis turns autoRaf on by default; switch it off so Lenis doesn't run its own rAF loop */}
      <ReactLenis root options={{ autoRaf: false }} ref={lenisRef} />
      {children}
    </>
  )
}
```

3. Wrap the app in `app/layout.tsx`. The layout stays a server component; only the provider is a client component.

```tsx
import { TempusProvider } from './tempus-provider'

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <TempusProvider>{children}</TempusProvider>
      </body>
    </html>
  )
}
```

4. Any component that animates uses `useTempus` and is a client component (`'use client'`). Never call `Tempus.add` at the top level of a server component or a module that runs on the server; register in an effect or with `useTempus`.
5. If the project uses GSAP, hand GSAP's ticker to Tempus once, on the client (for example in a `useEffect` in the provider):

```tsx
useEffect(() => {
  gsap.ticker.lagSmoothing(0)
  gsap.ticker.remove(gsap.updateRoot)
  const unsubscribe = Tempus.add(({ time }) => gsap.updateRoot(time / 1000), { label: 'gsap' })
  return () => {
    unsubscribe?.()
    gsap.ticker.add(gsap.updateRoot)
  }
}, [])
```

6. To check frame cost during development, mount the profiler (see "Debugging").

Without Lenis, drop the `ReactLenis` element and the Lenis `useTempus` call. Keep `<ReactTempus />` only if third-party code calls rAF directly.

## Integrations

### Lenis (vanilla)

```js
const lenis = new Lenis({ autoRaf: false })
Tempus.add(({ time }) => lenis.raf(time), { order: -1, label: 'lenis' })
```

`lenis.raf` expects a time in ms. Leave `autoRaf` off (it is off by default in plain Lenis; set it explicitly so nobody turns it on later), or Lenis runs a second loop and scrolls twice per frame.

### GSAP

```js
gsap.ticker.lagSmoothing(0)
gsap.ticker.remove(gsap.updateRoot)
Tempus.add(({ time }) => gsap.updateRoot(time / 1000), { label: 'gsap' })
```

GSAP wants seconds, so divide by 1000. `ScrollTrigger` reads scroll during the update, so with Lenis it must run after Lenis (`order` 0 or higher). Also call `lenis.on('scroll', ScrollTrigger.update)`.

### Three.js

```js
Tempus.add(() => renderer.render(scene, camera), { order: 1, label: 'render' })
```

Don't use `renderer.setAnimationLoop`; that is a second loop.

### React Three Fiber

Stop R3F's own loop with `frameloop="never"` and drive it from Tempus:

```tsx
'use client'
import { Canvas, useThree } from '@react-three/fiber'
import { useTempus } from 'tempus/react'

function TempusFrameloop() {
  const advance = useThree((state) => state.advance)
  useTempus(({ time }) => advance(time), { order: 1, label: 'r3f' })
  return null
}

<Canvas frameloop="never">
  <TempusFrameloop />
  {/* scene */}
</Canvas>
```

`useFrame` callbacks inside the canvas still run, now in step with Lenis and the rest of the loop.

### Code you can't change

If a library calls `requestAnimationFrame` itself and has no option to take an external ticker, call `Tempus.patch()` (or render `<ReactTempus />`). Every native rAF call then runs inside the shared loop at `order` 0. `Tempus.unpatch()` restores the native functions.

## Patterns

### Throttle work that doesn't need every frame

```js
Tempus.add(updateCollisions, { fps: 30 })   // 30 times a second
Tempus.add(updateMinimap, { fps: '50%' })   // every other frame
```

`deltaTime` in a throttled callback is the time since that callback last ran, not since the last frame.

### Spend only the time the frame has left

```js
Tempus.add((state) => {
  while (state.budget() > 0 && queue.length) processNext(queue)
}, { order: 2, label: 'background-work' })
```

`budget()` is live: each call reflects the time already spent. It is measured against `Tempus.targetFps` (default 60, about 16.7ms). For work that can wait until the browser is idle, `requestIdleCallback` is a better fit.

### Alternate heavy jobs between frames

```js
Tempus.add(({ frame }) => {
  if (frame % 2 === 0) simulate()
  else rebuildSpatialIndex()
})
```

### Pause everything

`Tempus.pause()` stops every callback (for example while a modal is open or the tab is hidden). `Tempus.play()` resumes.

## Common mistakes

| Mistake | Fix |
| --- | --- |
| Positional callback arguments: `Tempus.add((time, deltaTime) => lenis.raf(time))` | v1 passes one object: `Tempus.add(({ time, deltaTime }) => ...)`. Nothing throws; the animation silently stops, because `time` is now an object. |
| `getBoundingClientRect()` or `offsetTop` inside a callback | Measure on mount and resize, cache, read the cache in the loop. |
| A component or library running its own rAF loop next to Tempus | Move it into `Tempus.add` / `useTempus`, or call `Tempus.patch()`. |
| Lenis with `autoRaf: true` and also `lenis.raf` in Tempus | Set `autoRaf: false`. Otherwise Lenis advances twice per frame. |
| GSAP still on its own ticker as well as in Tempus | `gsap.ticker.remove(gsap.updateRoot)` before adding it to Tempus. |
| Scroll-linked effect reads a stale scroll value | Give Lenis `order: -1` and leave readers at `0` or higher. |
| Using `priority` | Rename to `order`. Same meaning. |
| Storing the `state` object and reading it later | The same object is reused every frame. Copy the numbers you need (`const { time } = state`). |
| Calling `unsubscribe()` during SSR or in shared code | `Tempus.add` returns `undefined` on the server. Call `unsubscribe?.()`. |
| `setState` every frame in React | Write to refs or styles directly; keep React state for things that change rarely. |
| Rendering `<ReactTempus />` in several components | Render it once near the root. |
| Old `idle` option | Removed in v1. Gate the work on `state.budget()`. |

## Debugging

```js
import { profiler } from 'tempus/profiler'

const overlay = profiler({ corner: 'top-left' })
// later: overlay.destroy()
```

The overlay draws every callback (added and patched) across one frame's budget, with over-budget time in red. Give callbacks a `label` so they are easy to find. Load it only in development, for example behind `process.env.NODE_ENV !== 'production'`. `Tempus.inspect()` returns the same timing data as an array if you want to log it.

## Migrating from 0.x

- Callbacks receive one `state` object `{ time, deltaTime, frame, budget }` instead of `(time, deltaTime, frameCount)`.
- `frameCount` is now `state.frame`.
- `priority` is renamed to `order` (the old name still works).
- The numeric `idle` option is gone; use `state.budget()`.
- `useTempus` callbacks receive the same `state` object.

After upgrading, search the codebase for `Tempus.add(` and `useTempus(` and update every callback signature. If an animation freezes right after the upgrade, check the signatures first.
