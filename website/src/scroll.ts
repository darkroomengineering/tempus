// Desktop smooth scrolling.
//
// On wheel/trackpad desktops (fine pointer, hover, no reduced motion) wheel
// input is eased toward a target inside the Tempus loop at order -1, before
// anything else in the frame. Touch, keyboard, the scrollbar, anchors and
// find-in-page keep native scrolling; a native scroll that the scroller didn't
// cause re-syncs its target. While the visitor has paused the loop, the wheel
// scrolls natively too.

import Tempus from 'tempus'
import { isPaused, onState, reducedMotion, wake } from './loop'

// Fraction of the remaining distance covered per 60 Hz frame.
const EASE = 0.12
const LINE_HEIGHT = 16

// How far the page can scroll. Measured when the page's size changes, so the
// wheel handler never reads layout.
let max = 0

function measure() {
  max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
}
new ResizeObserver(measure).observe(document.body)
addEventListener('resize', measure, { passive: true })

let target = window.scrollY
let current = target
let smoothing = false

// A pause or a rest ends any glide in progress, so it can't resume later
// toward a position the visitor has since left.
onState((state) => {
  if (state !== 'running') smoothing = false
})

addEventListener(
  'scroll',
  () => {
    const y = window.scrollY
    // While smoothing, scroll events near `current` are our own scrollTo().
    if (!smoothing || Math.abs(y - current) > 2) {
      // Native scroll (keyboard, scrollbar, anchor, touch): take it as truth.
      smoothing = false
      target = current = y
    }
  },
  { passive: true }
)

const fineWheel = matchMedia('(hover: hover) and (pointer: fine)')

function smoothEnabled() {
  return fineWheel.matches && !reducedMotion.matches && !isPaused()
}

function scrollableAncestor(el: EventTarget | null, dx: number, dy: number) {
  let node = el instanceof Element ? el : null
  while (node && node !== document.body) {
    if (node instanceof HTMLElement) {
      if (dy && node.scrollHeight > node.clientHeight) {
        const { overflowY } = getComputedStyle(node)
        if (overflowY === 'auto' || overflowY === 'scroll') return true
      }
      if (dx && node.scrollWidth > node.clientWidth) {
        const { overflowX } = getComputedStyle(node)
        if (overflowX === 'auto' || overflowX === 'scroll') return true
      }
    }
    node = node.parentElement
  }
  return false
}

addEventListener(
  'wheel',
  (event) => {
    if (!smoothEnabled() || event.ctrlKey) return
    // Horizontal gestures and nested scrollers keep native behavior.
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
    if (scrollableAncestor(event.target, event.deltaX, event.deltaY)) return

    const unit =
      event.deltaMode === 1
        ? LINE_HEIGHT
        : event.deltaMode === 2
          ? window.innerHeight
          : 1
    event.preventDefault()
    if (!smoothing) target = current = window.scrollY
    target = Math.min(max, Math.max(0, target + event.deltaY * unit))
    smoothing = true
    wake()
  },
  { passive: false }
)

Tempus.add(
  ({ deltaTime }) => {
    if (!smoothing) return
    const k = 1 - (1 - EASE) ** ((deltaTime || 16.67) / 16.67)
    current += (target - current) * k
    if (Math.abs(target - current) < 0.5) {
      current = target
      smoothing = false
    }
    window.scrollTo(0, current)
    wake()
  },
  { order: -1, label: 'scroll' }
)
