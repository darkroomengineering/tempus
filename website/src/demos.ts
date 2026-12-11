// Live demos inside the story. Each one runs only while it is on screen.
// Loaded by main.ts when the visitor first nears one.

import Tempus from 'tempus'
import { loadProfiler } from './idle'
import { hold, offClock, reducedMotion, whileVisible } from './loop'
import { currentRoute, tally } from './timer'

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
          { fps, label: `rates:${rate}` }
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
      ? 'The same loop now runs inside Tempus. It has a split on the timer, like everything else.'
      : 'This dial runs its own <code>requestAnimationFrame</code> loop. It is off the clock: the timer lists it, but cannot time it.'
    // Tell the timer about the one loop it cannot see for itself.
    if (running && !patched) offClock.add('dial')
    else offClock.delete('dial')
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
  if (!figure || !canvas || !add || !clear || !state) return
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D

  let count = 0
  let visible = false
  let width = 0
  let height = 0
  let dpr = 1
  let ink = '#111'
  const stops: (() => void)[] = []
  let stopTrack: (() => void) | undefined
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
  function runner(index: number) {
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
      const stop = runner(stops.length)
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
    } else if (target === 0 && stopTrack) {
      stopTrack()
      stopTrack = undefined
      release?.()
      release = undefined
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, canvas!.width, canvas!.height)
    }
    add!.disabled = count >= CROWD_MAX
    clear!.hidden = count === 0
    state!.textContent =
      count === 0
        ? `Each press adds ${CROWD_STEP} callbacks to this page's loop.`
        : `${count.toLocaleString('en-US')} extra callbacks, each moving one dot. They are one split on the timer. Check what the run takes now.`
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

// --- results: this page's splits, and the visit's tally ----------------------

function inspector() {
  const section = document.getElementById('live')
  const body = document.getElementById(
    'inspect'
  ) as HTMLTableSectionElement | null
  const runs = document.getElementById('runs')
  const lates = document.getElementById('lates')
  if (!section || !body) return
  let stop: (() => void) | undefined
  const thousands = new Intl.NumberFormat('en-US')

  function draw() {
    if (runs) runs.textContent = thousands.format(tally.attempts)
    if (lates) lates.textContent = thousands.format(tally.late)
    const rows = currentRoute()
    while (body!.rows.length > rows.length) body!.deleteRow(-1)
    rows.forEach((entry, index) => {
      const row = body!.rows[index] ?? body!.insertRow()
      while (row.cells.length < 4) row.insertCell()
      let avg = 0
      for (const part of entry.parts) avg += part.avg
      const cells = [
        entry.patched
          ? `${entry.name} ⟳`
          : entry.count > 1
            ? `${entry.name} ×${entry.count}`
            : entry.name,
        entry.ghost
          ? '–'
          : Number.isFinite(entry.order)
            ? String(entry.order)
            : 'last',
        entry.rate,
        entry.ghost ? 'off the clock' : `${avg.toFixed(3)} ms`,
      ]
      cells.forEach((text, i) => {
        const cell = row.cells[i] as HTMLTableCellElement
        if (i === 3) cell.className = 'num'
        if (cell.colSpan !== 1) cell.colSpan = 1
        if (cell.textContent !== text) cell.textContent = text
      })
    })
  }

  whileVisible(
    section,
    () => {
      const release = hold()
      const remove = Tempus.add(draw, { fps: 4, label: 'inspector' })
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

  // The profiler is only downloaded when asked for.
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
    // Clear of the timer, which holds the right-hand side on a wide screen.
    handle = profiler({
      corner: matchMedia('(width >= 960px)').matches
        ? 'bottom-left'
        : 'bottom-right',
    })
    releaseProfiler = hold()
    button.textContent = 'Close the profiler'
  })
}

export function demos() {
  ratesDemo()
  patchDemo()
  crowdDemo()
  inspector()
}
