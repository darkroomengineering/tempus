// Live demos in the feature sections. Each one runs only while it is on
// screen. Loaded by main.ts when the visitor first nears one.

import Tempus from 'tempus'
import { loadProfiler } from './idle'
import {
  hold,
  isPaused,
  onState,
  reducedMotion,
  restart,
  setPaused,
  whileVisible,
} from './loop'

// --- reading the loop ---------------------------------------------------------

type Row = {
  key: string
  name: string
  count: number
  order: number
  rate: string
  // Average ms per run, summed over the callbacks in the row.
  avg: number
}

function rateText(fps: number | string) {
  if (typeof fps === 'string') return fps
  return Number.isFinite(fps) ? `${fps} fps` : 'every frame'
}

function mean(samples: number[]) {
  if (samples.length === 0) return 0
  let sum = 0
  for (const sample of samples) sum += sample
  return sum / samples.length
}

// Tempus.inspect() as table rows, in the order the callbacks run. Neighbours
// with the same label and rate share a row. The slot Tempus.patch() adds is
// replaced by the loops it absorbed.
function readLoop() {
  const all = Tempus.inspect()
  const rows: Row[] = []
  for (const entry of all) {
    if (entry.source === 'patch') continue
    if (entry.label === 'tempus') {
      for (const absorbed of all) {
        if (absorbed.source !== 'patch') continue
        rows.push({
          key: `patch:${absorbed.label}`,
          name: absorbed.label,
          count: 1,
          order: entry.order,
          rate: 'patched',
          avg: mean(absorbed.samples),
        })
      }
      continue
    }
    const name =
      entry.label === 'tempus:profiler' ? 'profiler' : entry.label || 'callback'
    const rate = rateText(entry.fps)
    const key = `${name}|${rate}`
    const previous = rows[rows.length - 1]
    if (previous && previous.key === key) {
      previous.count++
      previous.avg += mean(entry.samples)
      continue
    }
    rows.push({
      key,
      name,
      count: 1,
      order: entry.order,
      rate,
      avg: mean(entry.samples),
    })
  }
  return rows
}

// One lap of a rates track, in ms. All dots cover the same distance per second;
// only how often their callback runs differs.
const LAP = 2400

// --- fps: three dots, three rates -------------------------------------------

function ratesDemo() {
  const figure = document.getElementById('rates')
  if (!figure) return
  const dots = [...figure.querySelectorAll<HTMLElement>('.dot')]
  let stops: (() => void)[] = []

  whileVisible(
    figure,
    () => {
      if (reducedMotion.matches) return
      const release = hold()
      stops = dots.map((dot) => {
        const rate = dot.dataset.fps
        const track = dot.parentElement as HTMLElement
        const fps = rate === 'display' ? Number.POSITIVE_INFINITY : Number(rate)
        // Track width is read once here, not per frame.
        const travel = track.clientWidth - dot.offsetWidth
        const remove = Tempus.add(
          ({ time }) => {
            const x = ((time % LAP) / LAP) * travel
            dot.style.transform = `translateX(${x.toFixed(1)}px)`
          },
          { fps, label: 'rates' }
        )
        return () => remove?.()
      })
      stops.push(release)
    },
    () => {
      for (const stop of stops) stop()
      stops = []
    }
  )
}

// --- patch: a dial with its own native requestAnimationFrame loop -----------

function patchDemo() {
  const figure = document.getElementById('patch')
  const toggle = document.getElementById('patch-toggle')
  const state = document.getElementById('patch-state')
  const hand = figure?.querySelector<HTMLElement>('.dial > span')
  if (!figure || !toggle || !state || !hand) return

  let visible = false
  let running = false
  let release: (() => void) | undefined

  // Written like third-party code: it knows nothing about Tempus and calls
  // whatever window.requestAnimationFrame is at the time.
  function spin() {
    if (!visible) {
      running = false
      render()
      return
    }
    hand!.style.transform = `rotate(${((performance.now() / 6) % 360).toFixed(1)}deg)`
    window.requestAnimationFrame(spin)
  }

  function render() {
    const patched = figure!.hasAttribute('data-patched')
    toggle!.setAttribute('aria-pressed', String(patched))
    toggle!.textContent = patched ? 'Tempus.unpatch()' : 'Tempus.patch()'
    state!.innerHTML = patched
      ? 'The same loop now runs inside Tempus. It is timed in the table below, and <code>Tempus.pause()</code> stops it.'
      : 'This dial runs its own <code>requestAnimationFrame</code> loop, outside Tempus.'
  }

  // Patched loops are labelled by function name, which the minifier shortens.
  Object.defineProperty(spin, 'name', { value: 'dial' })

  toggle.addEventListener('click', () => {
    if (figure.hasAttribute('data-patched')) {
      Tempus.unpatch()
      figure.removeAttribute('data-patched')
    } else {
      Tempus.patch()
      figure.setAttribute('data-patched', '')
    }
    render()
  })

  whileVisible(
    figure,
    () => {
      visible = true
      if (reducedMotion.matches) return
      // A patched loop rides Tempus, so keep Tempus awake while it's shown.
      release = hold()
      if (!running) {
        running = true
        window.requestAnimationFrame(spin)
      }
      render()
    },
    () => {
      visible = false
      release?.()
      release = undefined
    }
  )
}

// --- crowd: any number of extra callbacks, each moving one dot ---------------

const CROWD_STEP = 100
const CROWD_MAX = 1000
const LANES = 18

// A fixed scatter, 0..1, so a dot keeps its lane and speed across visits.
function scatter(n: number) {
  let t = (n + 0x6d2b79f5) | 0
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

function crowdDemo() {
  const figure = document.getElementById('crowd')
  const canvas = figure?.querySelector('canvas')
  const add = document.getElementById('crowd-add') as HTMLButtonElement | null
  const clear = document.getElementById('crowd-clear')
  const state = document.getElementById('crowd-state')
  const cost = document.getElementById('crowd-cost')
  if (!figure || !canvas || !add || !clear || !state || !cost) return
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D

  let count = 0
  let visible = false
  let width = 0
  let height = 0
  let dpr = 1
  let ink = '#111'
  const stops: (() => void)[] = []
  let stopTrack: (() => void) | undefined
  let stopMeter: (() => void) | undefined
  let release: (() => void) | undefined

  function fit() {
    dpr = Math.min(window.devicePixelRatio || 1, 2)
    width = canvas!.clientWidth
    height = canvas!.clientHeight
    canvas!.width = Math.round(width * dpr)
    canvas!.height = Math.round(height * dpr)
    ink = getComputedStyle(canvas!).color
  }
  const resizeObserver = new ResizeObserver(fit)
  resizeObserver.observe(canvas)

  // One callback per dot. Each knows its lane, speed and start, and draws
  // itself; `track` clears the canvas before the first of them runs.
  function dot(index: number) {
    const lane = Math.floor(scatter(index * 3) * LANES)
    const speed = 0.00004 + scatter(index * 3 + 1) * 0.00012
    const start = scatter(index * 3 + 2)
    return Tempus.add(
      ({ time }) => {
        const t = reducedMotion.matches ? 0 : time
        const x = ((t * speed + start) % 1) * (width + 4) - 4
        ctx.fillRect(x, 8 + lane * ((height - 20) / (LANES - 1)), 4, 4)
      },
      { order: 4, label: 'crowd' }
    )
  }

  // Brings the callbacks on the loop in line with `count`, adding or removing
  // only the difference. Off screen, none of them run.
  function sync() {
    const target = visible ? count : 0
    while (stops.length < target) {
      const stop = dot(stops.length)
      if (!stop) break
      stops.push(stop)
    }
    while (stops.length > target) stops.pop()?.()
    if (target > 0 && !stopTrack) {
      release = hold()
      stopTrack = Tempus.add(
        () => {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
          ctx.clearRect(0, 0, width, height)
          ctx.fillStyle = ink
        },
        { order: 3, label: 'track' }
      )
      // Twice a second, what the dots cost together.
      stopMeter = Tempus.add(
        () => {
          const row = readLoop().find((entry) => entry.name === 'crowd')
          if (!row) return
          cost!.textContent = `Together they take ${row.avg.toFixed(2)} ms of each frame.`
        },
        { order: 5, fps: 2, label: 'meter' }
      )
    } else if (target === 0 && stopTrack) {
      stopTrack()
      stopTrack = undefined
      stopMeter?.()
      stopMeter = undefined
      release?.()
      release = undefined
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, canvas!.width, canvas!.height)
    }
    add!.disabled = count >= CROWD_MAX
    clear!.hidden = count === 0
    state!.textContent =
      count === 0
        ? `Each press adds ${CROWD_STEP} callbacks to this page's loop. Each one moves a dot.`
        : `${count.toLocaleString('en-US')} extra callbacks in the same loop, each moving one dot.`
    if (count === 0) cost!.textContent = ''
  }

  add.addEventListener('click', () => {
    count = Math.min(CROWD_MAX, count + CROWD_STEP)
    sync()
  })
  clear.addEventListener('click', () => {
    count = 0
    sync()
    add.focus()
  })

  whileVisible(
    figure,
    () => {
      visible = true
      sync()
    },
    () => {
      visible = false
      sync()
    }
  )
}

// --- playback: the loop's own state, and its pause, play and restart ---------

function playbackDemo() {
  const figure = document.getElementById('playback')
  const timeEl = document.getElementById('pb-time')
  const deltaEl = document.getElementById('pb-delta')
  const frameEl = document.getElementById('pb-frame')
  const toggle = document.getElementById('pb-toggle')
  const again = document.getElementById('pb-restart')
  const state = document.getElementById('pb-state')
  if (!figure || !timeEl || !deltaEl || !frameEl) return
  if (!toggle || !again || !state) return
  const thousands = new Intl.NumberFormat('en-US')
  let stop: (() => void) | undefined

  function render() {
    const paused = isPaused()
    toggle!.setAttribute('aria-pressed', String(paused))
    toggle!.textContent = paused ? 'Tempus.play()' : 'Tempus.pause()'
    state!.textContent = paused
      ? 'Paused. Every callback on this page has stopped, the table below included. It plays again when you scroll on.'
      : "These are the values every callback receives, read from this page's loop."
  }

  toggle.addEventListener('click', () => setPaused(!isPaused()))
  again.addEventListener('click', restart)
  onState(render)

  whileVisible(
    figure,
    () => {
      const release = hold()
      const remove = Tempus.add(
        ({ time, deltaTime, frame }) => {
          timeEl.textContent = thousands.format(Math.round(time))
          deltaEl.textContent = deltaTime.toFixed(1)
          frameEl.textContent = thousands.format(frame)
        },
        // The numbers change less often for visitors who ask for less motion.
        { fps: reducedMotion.matches ? 4 : undefined, label: 'playback' }
      )
      stop = () => {
        remove?.()
        release()
      }
    },
    () => {
      stop?.()
      stop = undefined
      // A paused page looks broken anywhere but here.
      setPaused(false)
    }
  )
}

// --- inspect: this page's callbacks, and the profiler -----------------------

function inspector() {
  const section = document.getElementById('live')
  const body = document.getElementById(
    'inspect'
  ) as HTMLTableSectionElement | null
  if (!section || !body) return
  let stop: (() => void) | undefined

  function draw() {
    const rows = readLoop()
    while (body!.rows.length > rows.length) body!.deleteRow(-1)
    rows.forEach((entry, index) => {
      const row = body!.rows[index] ?? body!.insertRow()
      while (row.cells.length < 4) row.insertCell()
      const cells = [
        entry.count > 1 ? `${entry.name} ×${entry.count}` : entry.name,
        Number.isFinite(entry.order) ? String(entry.order) : 'last',
        entry.rate,
        `${entry.avg.toFixed(3)} ms`,
      ]
      cells.forEach((text, i) => {
        const cell = row.cells[i] as HTMLTableCellElement
        if (i === 3) cell.className = 'num-col'
        if (cell.colSpan !== 1) cell.colSpan = 1
        if (cell.textContent !== text) cell.textContent = text
      })
    })
  }

  whileVisible(
    section,
    () => {
      const release = hold()
      const remove = Tempus.add(draw, { order: 6, fps: 4, label: 'inspector' })
      stop = () => {
        remove?.()
        release()
      }
    },
    () => {
      stop?.()
      stop = undefined
    }
  )

  // The profiler is only downloaded when asked for, or in idle time.
  const button = document.getElementById('profiler')
  let handle: { destroy(): void } | undefined
  let releaseProfiler: (() => void) | undefined
  button?.addEventListener('click', async () => {
    if (handle) {
      handle.destroy()
      handle = undefined
      releaseProfiler?.()
      button.textContent = 'Open the profiler'
      return
    }
    const { profiler } = await loadProfiler()
    handle = profiler({ corner: 'bottom-right' })
    releaseProfiler = hold()
    button.textContent = 'Close the profiler'
  })
}

export function demos() {
  ratesDemo()
  patchDemo()
  crowdDemo()
  playbackDemo()
  inspector()
}
