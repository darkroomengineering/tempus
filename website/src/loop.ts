// Keeps the page's single Tempus loop running only while something moves.
//
// Everything per-frame on this page goes through Tempus. A `sleep` callback runs
// last in every frame; after IDLE_FRAMES frames with no wake() and no hold(),
// it pauses Tempus so the page costs nothing at rest. Scroll, wheel, resize
// and visible demos call wake() / hold() to start it again.

import Tempus from 'tempus'

const IDLE_FRAMES = 30

let quietFrames = 0
let holds = 0
const sleepListeners: ((asleep: boolean) => void)[] = []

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
