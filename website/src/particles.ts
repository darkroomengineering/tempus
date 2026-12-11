// Sparks thrown off the highlighted callback in the recording while the page
// scrolls.
//
// The simulation is a Tempus callback throttled to `fps: 30` (label
// `particles`); `render` draws it every frame through drawParticles(),
// interpolating between the last two steps so motion stays smooth at the
// display rate. Emission is proportional to how far the page scrolled since
// the last step, and sparks fly against the scroll direction.
//
// Invariant: all state lives in fixed-size typed arrays, so a step allocates
// nothing. A dead particle has life <= 0 and its slot is reused.

import Tempus from 'tempus'
import { instrument } from './frame'
import { reducedMotion, wake } from './loop'
import { scroll } from './scroll'

const MAX = 384
const GRAVITY = 900 // px/s²
const DRAG = 1.6 // 1/s
const PER_PX = 0.09 // sparks per px scrolled
const MAX_PER_STEP = 28
// Canvas reaches this far below the header so sparks can fall over the page.
const SPILL = 160

const px = new Float32Array(MAX) // position at the previous step
const py = new Float32Array(MAX)
const x = new Float32Array(MAX)
const y = new Float32Array(MAX)
const vx = new Float32Array(MAX)
const vy = new Float32Array(MAX)
const life = new Float32Array(MAX) // seconds left
const span = new Float32Array(MAX) // seconds at birth

let alive = 0
let cursor = 0
let lastStep = 0
let stepMs = 1000 / 30
let cleared = true

const header = document.getElementById('instrument') as HTMLElement
const canvas = document.createElement('canvas')
canvas.className = 'sparks'
canvas.setAttribute('aria-hidden', 'true')
header.append(canvas)
const ctx = canvas.getContext('2d') as CanvasRenderingContext2D
let dpr = 1
let hot = '#ff4f00'

function fit() {
  dpr = Math.min(window.devicePixelRatio || 1, 2)
  const w = header.clientWidth
  const h = header.clientHeight + SPILL
  canvas.width = Math.round(w * dpr)
  canvas.height = Math.round(h * dpr)
  hot = getComputedStyle(header).getPropertyValue('--hot').trim() || hot
  cleared = false
}
const resizeObserver = new ResizeObserver(fit)
resizeObserver.observe(header)

function emit(count: number, direction: number) {
  const top = instrument.barTop
  const height = instrument.barHeight
  for (let n = 0; n < count; n++) {
    const i = cursor
    cursor = (cursor + 1) % MAX
    if (life[i]! <= 0) alive++
    x[i] = px[i] = instrument.playheadX
    y[i] = py[i] = top + Math.random() * height
    vx[i] = -direction * (60 + Math.random() * 260) + (Math.random() - 0.5) * 80
    vy[i] = -(80 + Math.random() * 340)
    span[i] = life[i] = 0.45 + Math.random() * 0.7
  }
}

Tempus.add(
  ({ time, deltaTime }) => {
    const travel = scroll.travel
    scroll.travel = 0
    if (!reducedMotion.matches && travel !== 0 && instrument.barWidth > 0) {
      const count = Math.min(
        MAX_PER_STEP,
        Math.round(Math.abs(travel) * PER_PX)
      )
      if (count > 0) emit(count, Math.sign(travel))
    }
    if (alive === 0) return

    const dt = Math.min(deltaTime || stepMs, 100) / 1000
    stepMs = deltaTime || stepMs
    lastStep = time
    const drag = Math.exp(-DRAG * dt)
    let count = 0
    for (let i = 0; i < MAX; i++) {
      if (life[i]! <= 0) continue
      life[i]! -= dt
      if (life[i]! <= 0) continue
      px[i] = x[i]!
      py[i] = y[i]!
      vx[i]! *= drag
      vy[i] = (vy[i]! + GRAVITY * dt) * drag
      x[i]! += vx[i]! * dt
      y[i]! += vy[i]! * dt
      count++
    }
    alive = count
    wake()
  },
  { fps: 30, order: 2, label: 'particles' }
)

// Called by `render` every frame. Draws nothing, and writes nothing, when no
// spark is alive and the canvas is already clear.
export function drawParticles(time: number) {
  if (alive === 0) {
    if (!cleared) {
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      cleared = true
    }
    return
  }
  cleared = false
  const a = Math.min(1, Math.max(0, (time - lastStep) / stepMs))
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = hot
  for (let i = 0; i < MAX; i++) {
    const l = life[i]!
    if (l <= 0) continue
    const k = l / span[i]!
    ctx.globalAlpha = k
    const size = 1.5 + k * 2
    ctx.fillRect(
      px[i]! + (x[i]! - px[i]!) * a - size / 2,
      py[i]! + (y[i]! - py[i]!) * a - size / 2,
      size,
      size
    )
  }
  ctx.globalAlpha = 1
}
