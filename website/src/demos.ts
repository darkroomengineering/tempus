// Live demos inside the story. Each one runs only while it is on screen.

import Tempus from 'tempus'
import { loadProfiler } from './idle'
import { hold, reducedMotion, whileVisible } from './loop'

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
      ? 'The same loop now runs inside Tempus, in order with everything else. The page has one loop.'
      : 'This dial runs its own <code>requestAnimationFrame</code> loop. The page has two loops.'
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
    },
    () => {
      visible = false
      release?.()
      release = undefined
    }
  )
}

// --- inspector: this page's own callbacks, from Tempus.inspect() ------------

function inspector() {
  const section = document.getElementById('live')
  const body = document.getElementById(
    'inspect'
  ) as HTMLTableSectionElement | null
  if (!section || !body) return
  let stop: (() => void) | undefined

  function rateText(fps: number | string) {
    if (typeof fps === 'string') return fps
    return Number.isFinite(fps) ? `${fps} fps` : 'every frame'
  }

  function draw() {
    const rows = Tempus.inspect()
    while (body!.rows.length > rows.length) body!.deleteRow(-1)
    rows.forEach((info, index) => {
      const row = body!.rows[index] ?? body!.insertRow()
      while (row.cells.length < 4) row.insertCell()
      const avg = info.samples.length
        ? info.samples.reduce((a, b) => a + b, 0) / info.samples.length
        : 0
      const cells = [
        info.source === 'patch' ? `${info.label || 'anonymous'} ⟳` : info.label,
        Number.isFinite(info.order) ? String(info.order) : 'last',
        info.source === 'patch' ? 'patched' : rateText(info.fps),
        `${avg.toFixed(3)} ms`,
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
    handle = profiler({ corner: 'bottom-right' })
    releaseProfiler = hold()
    button.textContent = 'Close the profiler'
  })
}

// --- copy buttons ---------------------------------------------------------

function copyButtons() {
  for (const button of document.querySelectorAll<HTMLElement>('[data-copy]')) {
    const status = button.querySelector('.copy-state')
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(button.dataset.copy ?? '')
        if (status) status.textContent = 'Copied'
      } catch {
        if (status) status.textContent = 'Select to copy'
      }
      setTimeout(() => {
        if (status) status.textContent = 'Copy'
      }, 2000)
    })
  }
}

export function demos() {
  ratesDemo()
  patchDemo()
  inspector()
  copyButtons()
}
