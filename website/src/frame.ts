// The recording: a live profile of this page, drawn in the sticky header.
//
// Two rows on one canvas:
// - the frame: 0 to 16.67 ms, with this page's script time as a sliver at the
//   start and the rest left as headroom;
// - the zoom: that sliver magnified to full width, one block per callback in
//   the order it runs, sized by its measured time (Tempus.inspect()).
// Lines join the sliver to the zoom, like a lens.
//
// Each section.step[data-step] highlights the callbacks it is about while the
// reading line (READ_LINE of the viewport height) is inside it.
//
// Four callbacks share the work, the way the page tells it:
// - `profile` (fps 10, order 50) reads Tempus.inspect() and averages it.
//   Averages, because browsers round performance.now() (often to 0.1 ms), so
//   one frame's timing is noise and many frames' is not.
// - `animate` (order 0) picks the highlighted step from scroll and springs the
//   highlight's position toward it.
// - `render` (order 1) writes the readout, draws the canvas when something
//   changed, and draws the particles.
// Section ranges and canvas geometry are measured on resize, outside the loop.

import Tempus from 'tempus'
import { onSleep, wake } from './loop'
import { drawParticles } from './particles'
import { measureScroll, scroll } from './scroll'

const BUDGET = 16.67
const READ_LINE = 0.55
// Fraction of the remaining gap closed per 60 Hz frame.
const SPRING = 0.22
const ROW_A = 18 // frame row height, px
const LENS = 22 // gap between the rows, px
const ROW_B = 28 // zoom row height, px
const LABELS = 30 // label space under the zoom row, px

type Block = {
  label: string
  detail: string
  ms: number
  // Position in the zoom row, 0..1.
  a: number
  b: number
  patched: boolean
}

// Which callbacks each step is about. `present` highlights the headroom.
const STEPS: Record<string, (b: Block) => boolean> = {
  order: (b) => ['scroll', 'animate', 'render'].includes(b.label),
  fps: (b) => b.label === 'particles',
  patch: (b) => b.patched,
  budget: (b) => b.label === 'idle',
  present: () => false,
}

// Shared state, read by particles.ts: sparks fly from the highlight.
export const instrument = {
  playheadX: 0,
  barLeft: 0,
  barWidth: 0,
  barTop: 0,
  barHeight: 0,
}

const header = document.getElementById('instrument') as HTMLElement
const canvas = document.getElementById('profile') as HTMLCanvasElement
const g = canvas.getContext('2d') as CanvasRenderingContext2D
const msEl = document.getElementById('ms') as HTMLElement
const nowEl = document.getElementById('now') as HTMLElement

let blocks: Block[] = []
let total = 0 // ms of script per frame, averaged
let shownTotal = 0
let step = '' // highlighted step, '' for none
let focus = 0 // highlight centre in the zoom row, 0..1, sprung
let focusTarget = 0
let dirty = true
let stepsDirty = true
let paused = false
let lastMs = ''
let lastNow = ''

let width = 0
let dpr = 1
let ranges: { name: string; y0: number; y1: number }[] = []
const colors = {
  ink: '#111214',
  mute: '#4e5056',
  line: '#c4c6cb',
  grey: '#7c7e85',
  hot: '#ff4f00',
  bg: '#e9eaec',
}

// light-dark() only resolves on a real property, so read through a probe.
const probe = document.createElement('i')
probe.hidden = true
header.append(probe)
function readColors() {
  for (const key of Object.keys(colors) as (keyof typeof colors)[]) {
    probe.style.color = `var(--${key})`
    colors[key] = getComputedStyle(probe).color
  }
  dirty = true
}

function measure() {
  measureScroll()
  const line = window.innerHeight * READ_LINE
  ranges = [...document.querySelectorAll<HTMLElement>('.step')].map((el) => {
    const rect = el.getBoundingClientRect()
    const top = rect.top + window.scrollY - line
    return { name: el.dataset.step ?? '', y0: top, y1: top + rect.height }
  })

  dpr = Math.min(window.devicePixelRatio || 1, 2)
  width = canvas.clientWidth
  const height = ROW_A + LENS + ROW_B + LABELS
  canvas.style.height = `${height}px`
  canvas.width = Math.round(width * dpr)
  canvas.height = Math.round(height * dpr)

  const head = header.getBoundingClientRect()
  const box = canvas.getBoundingClientRect()
  instrument.barLeft = box.left - head.left
  instrument.barWidth = width
  instrument.barTop = box.top - head.top + ROW_A + LENS
  instrument.barHeight = ROW_B
  readColors()
  stepsDirty = true
  wake()
}

// profile: this page's callbacks, in the order they run.
Tempus.add(
  () => {
    const entries = Tempus.inspect()
    const patched = entries.filter((e) => e.source === 'patch')
    const next: Block[] = []
    for (const e of entries) {
      if (e.source === 'patch' || e.samples.length === 0) continue
      const ms = e.samples.reduce((s, v) => s + v, 0) / e.samples.length
      // The patch slot runs every absorbed loop; name it after them.
      const isSlot = e.label === 'tempus'
      next.push({
        label: isSlot
          ? `${patched.map((p) => p.label).join(', ') || 'rAF'} ⟳`
          : e.label,
        detail: isSlot
          ? 'patched'
          : typeof e.fps === 'number' && Number.isFinite(e.fps)
            ? `fps ${e.fps}`
            : `order ${e.order === Number.POSITIVE_INFINITY ? 'last' : e.order}`,
        ms,
        a: 0,
        b: 0,
        patched: isSlot,
      })
    }
    total = next.reduce((s, b) => s + b.ms, 0)
    let at = 0
    for (const b of next) {
      b.a = total ? at / total : 0
      at += b.ms
      b.b = total ? at / total : 0
    }
    blocks = next
    stepsDirty = true
    dirty = true
  },
  { fps: 10, order: 50, label: 'profile' }
)

// animate: which step is highlighted, and the springs.
Tempus.add(
  ({ deltaTime }) => {
    if (stepsDirty) {
      stepsDirty = false
      const y = scroll.y
      const hit = ranges.find((r) => y >= r.y0 && y < r.y1)
      const next = hit?.name ?? ''
      if (next !== step) {
        step = next
        dirty = true
      }
      const lit = blocks.filter((b) => STEPS[step]?.(b))
      focusTarget = lit.length
        ? (lit[0]!.a + lit[lit.length - 1]!.b) / 2
        : step === 'present'
          ? -1 // the headroom, in the frame row
          : 0.5
    }
    const k = 1 - (1 - SPRING) ** ((deltaTime || 16.67) / 16.67)
    const spring = (from: number, to: number) =>
      Math.abs(to - from) < 0.0005 ? to : from + (to - from) * k
    // The readout follows the 10 fps averages as they come, without a spring:
    // a spring here would keep waking the loop and the page would never rest.
    if (shownTotal !== total) {
      shownTotal = total
      dirty = true
    }
    const moving = focus !== focusTarget
    focus = spring(focus, focusTarget)
    if (moving) {
      dirty = true
      wake()
    }
    const headroomX = Math.min(
      width,
      (total / BUDGET) * width + (width - (total / BUDGET) * width) / 2
    )
    instrument.playheadX =
      instrument.barLeft + (focus < 0 ? headroomX : focus * width)
  },
  { order: 0, label: 'animate' }
)

function us(ms: number) {
  return ms < 1 ? `${Math.round(ms * 1000)} µs` : `${ms.toFixed(2)} ms`
}

function draw() {
  const W = width
  g.setTransform(dpr, 0, 0, dpr, 0, 0)
  g.clearRect(0, 0, W, ROW_A + LENS + ROW_B + LABELS)
  g.font = '500 11px ui-monospace, "SF Mono", Menlo, Consolas, monospace'
  g.textBaseline = 'middle'

  // Frame row: 0 to 16.67 ms.
  const sliver = Math.max(2, (total / BUDGET) * W)
  g.strokeStyle = colors.ink
  g.lineWidth = 1
  g.strokeRect(0.5, 0.5, W - 1, ROW_A - 1)
  g.fillStyle = colors.ink
  g.fillRect(0, 0, sliver, ROW_A)
  if (step === 'present') {
    g.fillStyle = colors.hot
    g.globalAlpha = 0.16
    g.fillRect(sliver, 1, W - sliver - 1, ROW_A - 2)
    g.globalAlpha = 1
  }
  // 1 ms ticks.
  g.fillStyle = colors.mute
  for (let ms = 1; ms < BUDGET; ms++) {
    g.fillRect(Math.round((ms / BUDGET) * W), ROW_A, 1, ms % 5 ? 3 : 6)
  }
  g.fillStyle = step === 'present' ? colors.hot : colors.mute
  g.textAlign = 'right'
  g.fillText(`headroom ${(BUDGET - total).toFixed(2)} ms`, W - 8, ROW_A / 2 + 1)

  // Lens.
  const top = ROW_A + LENS
  g.strokeStyle = colors.line
  g.beginPath()
  g.moveTo(0.5, ROW_A + 6)
  g.lineTo(0.5, top)
  g.moveTo(sliver, ROW_A)
  g.lineTo(W - 0.5, top)
  g.stroke()
  g.textAlign = 'left'
  g.fillStyle = colors.mute
  g.fillText(
    `× ${Math.round(BUDGET / Math.max(total, 0.01))}`,
    Math.min(sliver + 12, W - 40),
    ROW_A + LENS / 2 + 2
  )

  // Zoom row: one block per callback.
  const lit = STEPS[step]
  for (const b of blocks) {
    const x0 = b.a * W
    const bw = Math.max(1, (b.b - b.a) * W - 1)
    g.fillStyle = lit?.(b) ? colors.hot : b.patched ? colors.grey : colors.ink
    g.fillRect(x0, top, bw, ROW_B)
    if (bw > g.measureText(b.label).width + 10) {
      g.fillStyle = colors.bg
      g.fillText(b.label, x0 + 5, top + ROW_B / 2 + 1)
    }
  }
  // Under the row: name, time and detail. Highlighted blocks always get one;
  // others only when it fits without running into the previous label.
  let end = -Infinity
  for (const b of blocks) {
    const on = lit?.(b) ?? false
    const x0 = b.a * W
    const bw = (b.b - b.a) * W
    const first =
      bw > g.measureText(b.label).width + 10
        ? us(b.ms)
        : `${b.label} ${us(b.ms)}`
    const tw = Math.max(
      g.measureText(first).width,
      g.measureText(b.detail).width
    )
    let x = Math.max(x0 + 1, end + 12)
    if (x + tw > W) x = W - tw
    if (!on && (x > x0 + 1 || tw > bw - 6)) continue
    g.fillStyle = on ? colors.hot : colors.mute
    g.fillText(first, x, top + ROW_B + 10)
    g.fillText(b.detail, x, top + ROW_B + 23)
    end = x + tw
  }
}

// render: the only DOM and canvas writes of the recording.
Tempus.add(
  ({ time }) => {
    const ms = shownTotal.toFixed(2).padStart(5, '0')
    if (ms !== lastMs) {
      lastMs = ms
      msEl.textContent = ms
    }
    const lit = blocks.filter((b) => STEPS[step]?.(b))
    const now = paused
      ? 'loop paused · nothing moves, so nothing runs'
      : step === 'present'
        ? `of ${BUDGET} ms · the rest is headroom`
        : lit.length
          ? `of ${BUDGET} ms · ${lit.map((b) => b.label).join(' → ')}`
          : `of ${BUDGET} ms · ${blocks.length} callbacks, measured live`
    if (now !== lastNow) {
      lastNow = now
      nowEl.textContent = now
    }
    if (dirty && width > 0) {
      dirty = false
      draw()
    }
    drawParticles(time)
  },
  { order: 1, label: 'render' }
)

scroll.onChange(() => {
  stepsDirty = true
})

onSleep((asleep) => {
  paused = asleep
  // Written here because the loop that would write it has stopped.
  if (asleep) {
    lastNow = 'loop paused · nothing moves, so nothing runs'
    nowEl.textContent = lastNow
  }
})

matchMedia('(prefers-color-scheme: dark)').addEventListener(
  'change',
  readColors
)
const resizeObserver = new ResizeObserver(measure)
resizeObserver.observe(document.body)
document.fonts?.ready.then(measure)
