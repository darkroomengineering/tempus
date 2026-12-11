// Keeps the page's single Tempus loop running only while something needs it.
//
// Everything per-frame on this page goes through Tempus. A `sleep` callback runs
// last in every frame; after IDLE_FRAMES frames with no wake() and no hold(),
// it pauses Tempus so the page costs nothing at rest. Scrolling, resizing and
// visible demos call wake() / hold() to start it again.
//
// The pause button in the playback demo goes through setPaused(), which wake()
// and hold() respect: a loop the visitor paused stays paused.

import Tempus from 'tempus'

const IDLE_FRAMES = 30

export type LoopState = 'running' | 'asleep' | 'paused'

let quietFrames = 0
let holds = 0
let paused = false
const listeners: ((state: LoopState) => void)[] = []

// Called when the loop starts, pauses itself, or is paused by the visitor.
export function onState(listener: (state: LoopState) => void) {
  listeners.push(listener)
}

function emit(state: LoopState) {
  for (const listener of listeners) listener(state)
}

export function wake() {
  quietFrames = 0
  if (paused || Tempus.isPlaying) return
  Tempus.play()
  emit('running')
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

export function isPaused() {
  return paused
}

// The visitor's own pause and play.
export function setPaused(next: boolean) {
  if (next === paused) return
  paused = next
  if (paused) {
    Tempus.pause()
    emit('paused')
  } else {
    wake()
  }
}

// Tempus.restart(): time and frame count back to 0, and playing again.
export function restart() {
  paused = false
  quietFrames = 0
  Tempus.restart()
  emit('running')
}

Tempus.add(
  () => {
    if (holds > 0) return
    if (++quietFrames > IDLE_FRAMES) {
      Tempus.pause()
      emit('asleep')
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

addEventListener('resize', wake, { passive: true })
