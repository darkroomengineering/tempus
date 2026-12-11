---
name: tempus-raf-audit
description: Audit and optimize a website's requestAnimationFrame usage with Tempus. Use when asked to find every rAF loop in a codebase, cut animation jank or dropped frames, lower main-thread or battery cost of animations, consolidate Lenis, GSAP, Three.js, React Three Fiber, Motion or hand-written loops onto one Tempus loop, or measure frame cost with Tempus.inspect and tempus/profiler.
---

# Audit and optimize rAF with Tempus

Most sites that animate end up with several `requestAnimationFrame` (rAF) loops nobody planned: one per component, one per library, a smooth-scroll loop, a WebGL loop, a GSAP ticker. Each one runs every frame, they run in no defined order, and nobody can see what each one costs. This skill finds those loops, moves them onto one Tempus loop, cuts the work they do, and proves the result with numbers.

For Tempus API details and integration snippets (Lenis, GSAP, Three.js, R3F, Next.js setup), use the `tempus` skill. This skill is the process around it.

Work through the five steps in order and keep notes as you go: the final step is a short report.

1. Inventory every loop in the code.
2. Measure the page before changing anything.
3. Consolidate the loops onto Tempus.
4. Optimize what runs inside the loop.
5. Measure again and report.

## 1. Inventory every loop

Search the source, not `node_modules`. Run each search and list every hit with its file, line and what it animates.

```bash
# Direct rAF loops
rg -n "requestAnimationFrame|cancelAnimationFrame" --glob '!**/node_modules/**' --glob '!**/dist/**'

# Library loops that run their own ticker
rg -n "setAnimationLoop|gsap\.ticker|autoRaf|useFrame|frameloop|new Lenis|ReactLenis|Ticker\.shared|app\.ticker" --glob '!**/node_modules/**'

# Animation driven by timers (a loop in disguise)
rg -n "setInterval|setTimeout\(.*(16|17|33)\b" --glob '!**/node_modules/**'

# Tempus already in use
rg -n "Tempus\.(add|patch)|useTempus|ReactTempus" --glob '!**/node_modules/**'

# Layout reads (check whether any of these run inside a loop)
rg -n "getBoundingClientRect|offset(Top|Left|Width|Height)|client(Width|Height)|scroll(Height|Width)|getComputedStyle" --glob '!**/node_modules/**'
```

Also check `package.json` for libraries that animate: `lenis`, `gsap`, `three`, `@react-three/fiber`, `motion` / `framer-motion`, `pixi.js`, `lottie-web`, `swiper`, `ogl`, `@theatre/core`, `matter-js`, carousel and marquee libraries. Each of these runs rAF somewhere, even when the app code never mentions it.

Classify each loop in a table like this:

| Loop | Where | Kind | Runs when | Order need |
| --- | --- | --- | --- | --- |
| Smooth scroll | `app/providers.tsx:12` | Lenis `autoRaf: true` | Always | Must run first |
| Hero shader | `components/hero.tsx:40` | Own `requestAnimationFrame` | Always, even off screen | Reads scroll, renders |
| Marquee | `components/marquee.tsx:8` | `setInterval(…, 16)` | Always | None |
| Fade-ins | Motion | Library loop | While animating | None |

"Kind" is one of: own rAF loop, library loop with an external-ticker option, library loop with no option (needs `Tempus.patch()`), timer loop, or already on Tempus.

## 2. Measure before changing anything

Get a baseline so the report can show a before and after. Use whichever of these the environment allows. They are listed from most to least precise.

### Count rAF callers at runtime

This script counts rAF calls by call site for 5 seconds. Some libraries keep a reference to `window.requestAnimationFrame` when they load, so the script must run before any app code. In Playwright, use `addInitScript`; by hand, paste it in a `<script>` at the very top of `<head>`. Pasting it in the console after load misses those libraries.

```js
;(() => {
  const native = window.requestAnimationFrame.bind(window)
  const sites = new Map()
  window.requestAnimationFrame = (callback) => {
    const site = (new Error().stack ?? '').split('\n').slice(2, 4).map((s) => s.trim()).join(' <- ')
    sites.set(site, (sites.get(site) ?? 0) + 1)
    return native(callback)
  }
  setTimeout(() => {
    window.requestAnimationFrame = native
    const rows = [...sites].map(([site, calls]) => ({ site, perSecond: +(calls / 5).toFixed(1) }))
    rows.sort((a, b) => b.perSecond - a.perSecond)
    console.table(rows)
    window.__rafCensus = rows
  }, 5000)
})()
```

Every row with a `perSecond` close to the display rate (60, 120…) is a loop that runs every frame. Loops that keep running while nothing on screen moves are the first thing to fix. Scroll the page during the 5 seconds, and also measure once without touching it.

A Playwright script (ES module, Node 18+) that collects the census, plus long-task time:

```js
import { chromium } from 'playwright'

const url = process.argv[2]

const browser = await chromium.launch()
const page = await browser.newPage()
await page.addInitScript({ path: './raf-census.js' }) // the script above
await page.addInitScript(() => {
  window.__longTasks = 0
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) window.__longTasks += entry.duration
  }).observe({ type: 'longtask', buffered: true })
})
await page.goto(url)
await page.mouse.wheel(0, 3000)
await page.waitForTimeout(5500)
console.log(await page.evaluate(() => ({ census: window.__rafCensus, longTaskMs: window.__longTasks })))
await browser.close()
```

### If the site already uses Tempus

Call `Tempus.patch()` early (or render `<ReactTempus />` once), then open the profiler in development:

```js
import { profiler } from 'tempus/profiler'
if (process.env.NODE_ENV !== 'production') profiler({ corner: 'bottom-right' })
```

The overlay lists every `Tempus.add` callback and every loop that `Tempus.patch()` absorbed, each sized by its share of the frame budget, with overflow in red. Absorbed loops are labelled with the callback's function name, or `anonymous#n`. Naming a function (`requestAnimationFrame(function heroLoop() { … })`) makes it identifiable.

For numbers you can log or compare, read `Tempus.inspect()`:

```js
const report = () =>
  Tempus.inspect().map(({ label, source, order, fps, samples }) => ({
    label,
    source,
    order,
    fps: String(fps),
    avgMs: +(samples.reduce((a, b) => a + b, 0) / (samples.length || 1)).toFixed(3),
    maxMs: +Math.max(0, ...samples).toFixed(3),
  }))
console.table(report())
console.log({ fps: Tempus.fps, usage: Tempus.usage })
```

`samples` holds the last 60 run times of each callback in ms. `Tempus.usage` is the share of the last frame spent in Tempus callbacks (0.25 means a quarter of the frame). `Tempus.fps` is the measured frame rate.

### Chrome Performance panel

Record 5 seconds of scrolling. Look for several "Animation Frame Fired" entries per frame (several loops), purple "Recalculate style" or "Layout" blocks inside them with a "Forced reflow" warning (layout reads in the loop), and frames longer than the display interval.

## 3. Consolidate onto Tempus

Goal: one native rAF loop for the whole page. Install Tempus if needed (`npm install tempus`) and move each loop from the inventory, starting with the ones that run always. The `tempus` skill has the exact snippets for Lenis, GSAP, Three.js, R3F and Next.js.

| Found | Replace with |
| --- | --- |
| Hand-written `function loop() { …; requestAnimationFrame(loop) }` | `Tempus.add(({ time, deltaTime }) => { … }, { label })`, keep the unsubscribe function and call it on teardown |
| The same in React (`useEffect` with rAF) | `useTempus(callback, { label })` from `tempus/react` |
| `setInterval(fn, 16)` or similar animation timers | `Tempus.add(fn)`, with `fps` if it should run less often |
| Lenis with `autoRaf: true` or its own rAF | `autoRaf: false` and `Tempus.add(({ time }) => lenis.raf(time), { order: -1, label: 'lenis' })` |
| GSAP's own ticker | `gsap.ticker.remove(gsap.updateRoot)`, `gsap.ticker.lagSmoothing(0)`, then `Tempus.add(({ time }) => gsap.updateRoot(time / 1000))` |
| `renderer.setAnimationLoop` (Three.js) | `Tempus.add(() => renderer.render(scene, camera), { order: 1 })` |
| R3F `<Canvas>` with the default frameloop | `frameloop="never"` and a `useTempus` that calls `advance(time)` at `order: 1` |
| A library with no external-ticker option (Motion, Lottie, carousels, marquees) | `Tempus.patch()`, or `<ReactTempus />` once near the root |

Rules while consolidating:

- **Give every callback a `label`.** The profiler and `Tempus.inspect()` are only useful when rows have names.
- **Set `order` from the data flow.** Whatever produces a value runs before whatever reads it: scroll (`-1`), then animation and scroll-linked effects (`0`), then rendering (`1`). A reader that runs before its producer shows last frame's value, which looks like lag.
- **Keep one owner per library.** After moving Lenis or GSAP onto Tempus, search again for a second `new Lenis`, `autoRaf`, or `gsap.ticker.add(gsap.updateRoot)` that would make it run twice per frame.
- **Call `Tempus.patch()` as early as possible**, before third-party code is imported, so libraries that keep a reference to `window.requestAnimationFrame` pick up the patched one. Check the profiler: a loop that should be absorbed but doesn't appear as a row has kept the native function.
- **Change behaviour only on purpose.** Consolidation should not change what users see. Note any intended visual change in the report.

## 4. Optimize what runs inside the loop

One loop is the starting point. These changes are where the time is saved. Go through every callback in the profiler, heaviest first.

### Don't run when there's nothing to do

The cheapest callback is one that isn't registered.

- **Off screen:** register the callback only while its element is visible.

  ```js
  let unsubscribe
  new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting) unsubscribe ??= Tempus.add(tick, { label: 'hero' })
    else { unsubscribe?.(); unsubscribe = undefined }
  }).observe(element)
  ```

  In React, keep a `visibleRef` set by the observer and `return` early from the `useTempus` callback, or render the animated component only while visible.

- **Settled:** a spring, lerp or inertia loop that has reached its target can remove itself and re-add on the next input. Compare against an epsilon (`Math.abs(target - current) < 0.001`) and snap to the target.
- **Paused UI:** use `Tempus.pause()` and `Tempus.play()` around full-screen overlays that hide animated content. Hidden tabs need nothing: the browser stops rAF, and Tempus with it.
- **Reduced motion:** when `matchMedia('(prefers-reduced-motion: reduce)')` matches, skip decorative loops entirely.

### Run less often when every frame isn't needed

```js
Tempus.add(updateParticles, { fps: 30, label: 'particles' })   // 30 times a second
Tempus.add(updateMinimap, { fps: '50%', label: 'minimap' })    // every other frame
```

Good candidates: physics or collision steps that are interpolated anyway, background effects, debug UIs, anything not tied to scroll or pointer input. Keep scroll-linked effects and anything under the cursor at full rate.

### Make motion frame-rate independent

Loops written for 60Hz run twice as fast on 120Hz screens. Replace per-frame constants with `deltaTime`:

```js
// Before: speed depends on the display rate
x += 2
current += (target - current) * 0.1

// After
x += 0.12 * deltaTime                                           // px per ms
current += (target - current) * (1 - Math.exp(-0.006 * deltaTime)) // damp
```

### Keep layout out of the loop

A layout read after a style write in the same frame forces the browser to lay out the page synchronously, often several times a frame. Move every `getBoundingClientRect`, `offset*`, `client*`, `scroll*` and `getComputedStyle` out of frame callbacks: measure on mount and in a `ResizeObserver`, cache the numbers, and read the cache in the loop. Read scroll from Lenis (`lenis.scroll`) or from a cached value updated by a passive `scroll` listener, not from `window.scrollY` next to style writes.

### Write cheaply

- Animate `transform` and `opacity`. Avoid `top`, `left`, `width`, `height`, `box-shadow` and filters that change every frame.
- Skip the write when the value hasn't changed since last frame.
- For many elements, write CSS custom properties on a shared parent, or batch writes in one callback instead of one callback per element.
- In React, write to refs and `element.style`; never `setState` every frame.

### Stop allocating per frame

Creating arrays, objects, closures or strings every frame feeds the garbage collector, and GC pauses show as random dropped frames. Reuse vectors and arrays, hoist constants out of the callback, and don't keep the `state` object Tempus passes (it is reused; copy the numbers).

### Spread heavy work

For work that can be deferred, such as decoding, building spatial indexes or progressive loading, spend only what the frame has left:

```js
Tempus.add((state) => {
  while (state.budget() > 0 && queue.length) processNext(queue)
}, { order: 2, label: 'background-work' })
```

Run it at the highest `order` so it uses time after the visible work. Two heavy jobs that don't need to run together can alternate on `state.frame % 2`.

### Raise the target for high-refresh screens

`budget()` and the profiler measure against `Tempus.targetFps`, 60 by default. If the site targets 120Hz displays, set `Tempus.targetFps = 120` while profiling to see the real 8.3ms budget.

## 5. Measure again and report

Repeat the measurements from step 2 under the same conditions (same page, same scroll, same viewport, production build when possible). Then write a short report for the developer:

```md
## rAF audit

**Before:** 6 rAF loops per frame (Lenis, GSAP, hero shader, marquee timer, 2 × Motion), 4 forced reflows per frame, ~9.8ms scripting per frame while scrolling.
**After:** 1 rAF loop (Tempus), 0 forced reflows, ~3.1ms per frame while scrolling, 0.4ms when idle.

| Callback | Order | fps | avg ms | Change |
| --- | --- | --- | --- | --- |
| lenis | -1 | ∞ | 0.15 | Moved from autoRaf |
| gsap | 0 | ∞ | 0.9 | Moved from gsap.ticker |
| hero | 1 | ∞ | 1.8 | Runs only while visible; rect cached on resize |
| marquee | 0 | 30 | 0.05 | Was setInterval(16) |

**Changed behaviour:** none. / The marquee now moves at the same speed on 120Hz screens.
**Left as is:** <loops not moved and why>.
**Next:** <optional follow-ups>.
```

State the measuring method next to each number, and say plainly when a number is an estimate. Don't claim a gain that wasn't measured.

## Checklist

- [ ] Every loop found by the searches and the runtime census is listed.
- [ ] Only Tempus calls native rAF (census shows one site, or the profiler shows every loop as a row).
- [ ] Every callback has a `label` and a deliberate `order`.
- [ ] No library runs a second loop (Lenis `autoRaf`, GSAP ticker, `setAnimationLoop`, R3F default frameloop).
- [ ] Off-screen and settled animations unregister or return early.
- [ ] Throttled with `fps` where full rate isn't needed.
- [ ] No layout reads inside callbacks.
- [ ] Motion uses `deltaTime`, not per-frame constants.
- [ ] Every `Tempus.add` has its unsubscribe called on teardown; React uses `useTempus`.
- [ ] Profiler and census code is development only.
- [ ] Before and after numbers are in the report.
