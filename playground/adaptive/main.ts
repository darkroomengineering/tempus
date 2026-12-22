import Tempus from 'tempus'
import { profiler } from 'tempus/profiler'

// Simulate main-thread work of a given cost.
function burn(ms: number) {
  const end = performance.now() + ms
  while (performance.now() < end) {
    // spin
  }
}

const $ = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T

const loadInput = $<HTMLInputElement>('load')
const costInput = $<HTMLInputElement>('cost')
const enabledInput = $<HTMLInputElement>('enabled')
const dot = $('bar-dot')
const canvas = $<HTMLCanvasElement>('particles')
const ctx = canvas.getContext('2d')!

let load = Number(loadInput.value)
let cost = Number(costInput.value)

loadInput.oninput = () => {
  load = Number(loadInput.value)
  $('load-out').textContent = `${load} ms`
}
costInput.oninput = () => {
  cost = Number(costInput.value)
  $('cost-out').textContent = `${cost} ms`
}

// Critical: never adaptive, so it keeps running every frame whatever the load.
Tempus.add(
  ({ time }) => {
    burn(load)
    const x = (Math.sin(time / 600) + 1) / 2
    dot.style.transform = `translateX(${x * (dot.parentElement!.clientWidth - 16)}px)`
  },
  { label: 'critical', order: -1 }
)

// Decorative: adaptive. Integrates with deltaTime so motion stays correct in
// time when frames are skipped; it only gets choppier.
const COUNT = 400
const particles = Array.from({ length: COUNT }, (_, i) => ({
  angle: (i / COUNT) * Math.PI * 2,
  radius: 40 + Math.random() * 140,
  speed: 0.2 + Math.random() * 0.8,
}))

function resize() {
  const dpr = Math.min(devicePixelRatio, 2)
  canvas.width = canvas.clientWidth * dpr
  canvas.height = canvas.clientHeight * dpr
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
}
resize()
addEventListener('resize', resize)

function drawParticles(deltaTime: number) {
  burn(cost)
  const w = canvas.clientWidth
  const h = canvas.clientHeight
  ctx.clearRect(0, 0, w, h)
  ctx.fillStyle = '#e30613'
  for (const p of particles) {
    p.angle += (p.speed * deltaTime) / 1000
    ctx.fillRect(
      w / 2 + Math.cos(p.angle) * p.radius * 1.6,
      h / 2 + Math.sin(p.angle) * p.radius * 0.6,
      3,
      3
    )
  }
}

let removeParticles: (() => void) | undefined
function addParticles() {
  removeParticles?.()
  removeParticles = Tempus.add(({ deltaTime }) => drawParticles(deltaTime), {
    label: 'particles',
    adaptive: enabledInput.checked,
  })
}
addParticles()
enabledInput.onchange = addParticles

// Stats readout, a few times a second.
Tempus.add(
  () => {
    const info = Tempus.inspect().find((i) => i.label === 'particles')
    const divisor = info?.divisor ?? 1
    // Average work per frame: a callback running 1 frame in N counts for 1/N.
    const work = Tempus.inspect()
      .filter((i) => i.source === 'add' && i.label !== 'tempus:profiler')
      .reduce((sum, i) => sum + (i.samples.at(-1) ?? 0) / (i.divisor ?? 1), 0)
    $('level').textContent = String(Tempus.adaptiveLevel)
    $('divisor').textContent =
      divisor === 1 ? 'every frame' : `1 frame in ${divisor}`
    $('work').textContent = `${work.toFixed(1)} ms`
    $('fps').textContent = `${Math.round(Tempus.fps ?? 0)} fps`
  },
  { label: 'stats', fps: 6 }
)

profiler({ corner: 'top-right' })
