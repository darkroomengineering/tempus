// Sparks thrown off the timer: a stream from the split being replayed while the
// page scrolls, and a gold burst when a split beats its best.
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
import { reducedMotion, wake } from './loop'
import { scroll } from './scroll'
import { instrument } from './timer'

const MAX = 384
const GRAVITY = 900 // px/s²
const DRAG = 1.6 // 1/s
const PER_PX = 0.09 // sparks per px scrolled
const MAX_PER_STEP = 28

const px = new Float32Array(MAX) // position at the previous step
const py = new Float32Array(MAX)
const x = new Float32Array(MAX)
const y = new Float32Array(MAX)
const vx = new Float32Array(MAX)
const vy = new Float32Array(MAX)
const life = new Float32Array(MAX) // seconds left
const span = new Float32Array(MAX) // seconds at birth
const gold = new Uint8Array(MAX) // 1 for a best-split spark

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
let goldColor = '#ffc53d'

// The canvas is sized in CSS: the panel, plus a spill below it on a phone so
// sparks can fall over the page.
function fit() {
  dpr = Math.min(window.devicePixelRatio || 1, 2)
  canvas.width = Math.round(canvas.clientWidth * dpr)
  canvas.height = Math.round(canvas.clientHeight * dpr)
  const style = getComputedStyle(header)
  hot = style.getPropertyValue('--hot').trim() || hot
  goldColor = style.getPropertyValue('--gold').trim() || goldColor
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
    gold[i] = 0
  }
}

// A small gold burst at (x0, y0), in the panel's coordinates.
export function burst(x0: number, y0: number) {
  if (reducedMotion.matches) return
  for (let n = 0; n < 14; n++) {
    const i = cursor
    cursor = (cursor + 1) % MAX
    if (life[i]! <= 0) alive++
    const angle = Math.random() * Math.PI * 2
    const speed = 60 + Math.random() * 200
    x[i] = px[i] = x0
    y[i] = py[i] = y0
    vx[i] = Math.cos(angle) * speed
    vy[i] = Math.sin(angle) * speed - 140
    span[i] = life[i] = 0.5 + Math.random() * 0.5
    gold[i] = 1
  }
  wake()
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
  let color = -1
  for (let i = 0; i < MAX; i++) {
    const l = life[i]!
    if (l <= 0) continue
    if (gold[i] !== color) {
      color = gold[i]!
      ctx.fillStyle = color ? goldColor : hot
    }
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
