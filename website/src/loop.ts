// Keeps the page's single Tempus loop running only while something moves.
//
// Everything per-frame on this page goes through Tempus. A `sleep` callback runs
// last in every frame; after IDLE_FRAMES frames with no wake() and no hold(),
// it pauses Tempus so the page costs nothing at rest. Input, resize and
// visible demos call wake() / hold() to start it again.
//
// `activity.at` is when the visitor last did something. The timer keeps
// replaying for a while after that, then lets the loop rest.

import Tempus from 'tempus'

const IDLE_FRAMES = 30

let quietFrames = 0
let holds = 0
const sleepListeners: ((asleep: boolean) => void)[] = []

export const activity = { at: performance.now() }

// Loops this page knows are running outside Tempus (the patch demo's dial
// before it is patched). The timer lists them as off the clock.
export const offClock = new Set<string>()

// Called with true when the loop pauses itself, and false when it wakes.
export function onSleep(listener: (asleep: boolean) => void) {
  sleepListeners.push(listener)
}

export function wake() {
  quietFrames = 0
  if (!Tempus.isPlaying) {
    Tempus.play()
    for (const listener of sleepListeners) listener(false)
  }
}

// How many hold()s are open.
export function holdCount() {
  return holds
}

// Keep the loop alive until the returned release() is called, e.g. while an
// animated demo is on screen.
export function hold() {
  holds++
  wake()
  let released = false
  return () => {
    if (released) return
    released = true
    holds--
    wake()
  }
}

Tempus.add(
  () => {
    if (holds > 0) return
    if (++quietFrames > IDLE_FRAMES) {
      Tempus.pause()
      for (const listener of sleepListeners) listener(true)
    }
  },
  { order: Number.POSITIVE_INFINITY, label: 'sleep' }
)

// Run `start` while `el` is on screen and `stop` when it leaves.
export function whileVisible(el: Element, start: () => void, stop: () => void) {
  let on = false
  const observer = new IntersectionObserver((entries) => {
    const visible = entries.some((entry) => entry.isIntersecting)
    if (visible === on) return
    on = visible
    if (on) start()
    else stop()
  })
  observer.observe(el)
}

export const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')

function input() {
  activity.at = performance.now()
  wake()
}
for (const type of [
  'pointermove',
  'pointerdown',
  'keydown',
  'touchstart',
  'wheel',
  'scroll',
] as const) {
  addEventListener(type, input, { passive: true, capture: true })
}
