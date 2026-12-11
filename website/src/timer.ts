// The timer: live splits for this page, in the sticky panel.
//
// Every frame is a run against 16.67 ms, and every Tempus callback is a split.
// A real run is over in a fraction of a millisecond, so the panel replays it in
// slow motion: it takes the averages of the last 60 runs from
// Tempus.inspect(), then walks down the splits, counting the time up. The
// attempt counter and the late-run count are real time, one per frame.
//
// Averages, because browsers round performance.now() (often to 0.1 ms), so one
// frame's timing is noise and many frames' is not.
//
// Replays count up from 0, and replay k shows a frame where a throttled
// callback runs only if k is a multiple of its interval in frames. A 30 fps
// callback on a 60 Hz screen reads "skip" on every other replay, as it does on
// every other frame.
//
// Three callbacks share the work, the way the page tells it:
// - `profile` (fps 10, order 50) reads Tempus.inspect() into `latest` and
//   notices when the set of callbacks changed.
// - `animate` (order 0) counts attempts, picks the highlighted step from
//   scroll and advances the replay.
// - `render` (order 1) makes every DOM write of the panel, only for values
//   that changed, and draws the particles.
// Section ranges and panel geometry are measured on resize, outside the loop.
//
// Each section.step[data-step] needs an entry in STEPS, which says which
// splits it lights up while the reading line is inside it.

import Tempus from 'tempus'
import {
  activity,
  hold,
  holdCount,
  offClock,
  onSleep,
  reducedMotion,
  wake,
} from './loop'
import { burst, drawParticles } from './particles'
import { measureScroll, scroll } from './scroll'

const BUDGET = 16.67
const READ_LINE = 0.5
// Keep replaying this long after the visitor's last input, then rest.
const KEEP_MS = 8000
const DONE_MS = 1700 // hold on a finished run
const STILL_MS = 2600 // the same, with reduced motion (no replay)
const RUN_MS = 1500 // replay time shared out by each split's measured time…
const STEP_MS = 150 // …plus this much per split, so short ones can be read
const SKIP_MS = 90
const EPSILON = 0.0005 // ms; a split must beat its best by this to go gold

type Part = { avg: number; every: number }

// One line of the route: a callback, or a run of callbacks sharing a label.
export type Entry = {
  key: string
  name: string
  note: string
  count: number
  order: number
  rate: string
  parts: Part[]
  patched: boolean
  // A loop this page knows is running outside Tempus. Listed, never timed.
  ghost: boolean
}

type Row = Entry & {
  ms: number
  runs: boolean
  canSkip: boolean
  delta: number | null
  gold: boolean
  // Share of the run, 0..1, and place in the replay, ms.
  a: number
  b: number
  at: number
  dur: number
}

const NOTES: Record<string, string> = {
  scroll: 'eases your wheel',
  animate: 'plays this replay',
  render: 'writes these numbers',
  particles: 'steps the sparks',
  rates: 'moves three dots',
  track: 'clears the track',
  crowd: 'one dot each',
  idle: 'spare-time work',
  profile: 'takes the splits',
  inspector: 'fills the results',
  profiler: 'the overlay you opened',
  sleep: 'stops the clock at rest',
}

// Which splits each step is about, and what the panel says meanwhile.
const STEPS: Record<
  string,
  { lit: (row: Row) => boolean; say: (rows: Row[]) => string }
> = {
  order: {
    lit: (r) => r.key === 'scroll' || r.key === 'animate' || r.key === 'render',
    say: () => 'the route · scroll, then animate, then render',
  },
  fps: {
    lit: (r) => r.canSkip || r.key === 'rates',
    say: () => 'skips · these sit out the frames in between',
  },
  patch: {
    lit: (r) => r.patched || r.ghost,
    say: (rows) =>
      rows.some((r) => r.patched)
        ? 'one clock · the dial is a split now'
        : rows.some((r) => r.ghost)
          ? 'one clock · the dial still runs off it'
          : 'one clock · every loop in the same run',
  },
  budget: {
    lit: (r) => r.key === 'idle',
    say: () => 'pace · idle only works with time to spare',
  },
  present: {
    lit: (r) => r.key === 'crowd' || r.key === 'track',
    say: () => 'finish · the rest of the frame is spare',
  },
}

// Where sparks fly from, in the panel's own coordinates. Read by particles.ts.
export const instrument = {
  playheadX: 0,
  barLeft: 0,
  barWidth: 0,
  barTop: 0,
  barHeight: 0,
}

// Real time, one per frame. Read by the results section.
export const tally = { attempts: 0, late: 0 }

const byId = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T
const panel = byId('instrument')
const attemptEl = byId('attempt')
const msEl = byId('ms')
const spareEl = byId('spare')
const frameEl = byId('frame')
const runEl = byId('run')
const segsEl = byId('segs')
const listEl = byId('splits')
const nowEl = byId('now')
const bestEl = byId('best')
const sobEl = byId('sob')
const lateEl = byId('late')
const thousands = new Intl.NumberFormat('en-US')

let latest: Entry[] = []
let rows: Row[] = []
let route = '' // signature of the rows being replayed
let routeChanged = false
let replay = 0
let total = 0 // ms of this replay's run
let runLength = 0 // ms the replay takes
let phase: 'wait' | 'run' | 'done' | 'rest' = 'wait'
let clock = 0 // ms into the phase
let active = 0 // split being replayed
let progress = 0 // 0..1 through it
let shown = 0 // run time on the big timer, ms
let newBest = false
let release: (() => void) | undefined
let paused = false
let hz = 60
let prevDelta = 0
const deltas = new Float32Array(32)
let deltaHead = 0

const bestSplit = new Map<string, number>() // by key×count
const bestRun = new Map<string, number>() // by route

// What `render` still has to write, and the elements it writes to.
let rowsDirty = false
let litDirty = false
let statsDirty = false
let builtRoute = ''
let rowEls: HTMLElement[] = []
let fillEls: HTMLElement[] = []
let segEls: HTMLElement[] = []
let rowClass: string[] = []
let filling = -1
const last = { attempt: -1, ms: '', spare: '', run: '', now: '', late: -1 }
const geometry = { rowsTop: 0, rowHeight: 0, timeX: 0 }

let step = ''
let stepsDirty = true
let ranges: { name: string; y0: number; y1: number }[] = []
const stepListeners: ((name: string) => void)[] = []

// Called with a step's name each time the reading line enters it.
export function onStep(listener: (name: string) => void) {
  stepListeners.push(listener)
}

// The route as last read: one entry per split.
export function currentRoute() {
  return latest
}

// --- reading the route --------------------------------------------------------

function everyOf(fps: number | string) {
  if (typeof fps === 'string') {
    return Math.max(1, Math.round(100 / Number.parseFloat(fps)))
  }
  if (!Number.isFinite(fps)) return 1
  return Math.max(1, Math.round(hz / fps))
}

function rateText(fps: number | string) {
  if (typeof fps === 'string') return fps
  return Number.isFinite(fps) ? `${fps} fps` : 'every frame'
}

function fallbackNote(order: number, fps: number | string) {
  if (typeof fps === 'string' || Number.isFinite(fps)) return rateText(fps)
  return `order ${order === Number.POSITIVE_INFINITY ? 'last' : order}`
}

function read() {
  const all = Tempus.inspect()
  const absorbed = all.filter((e) => e.source === 'patch')
  const out: Entry[] = []
  for (const e of all) {
    // Absorbed loops run inside the patch slot, which is in the list already.
    if (e.source === 'patch') continue
    const slot = e.label === 'tempus'
    const key = slot
      ? 'patch'
      : e.label === 'tempus:profiler'
        ? 'profiler'
        : e.label.split(':')[0] || 'callback'
    let sum = 0
    for (const sample of e.samples) sum += sample
    const part = {
      avg: e.samples.length ? sum / e.samples.length : 0,
      every: everyOf(e.fps),
    }
    const rate = slot ? 'patched' : rateText(e.fps)
    const prev = out[out.length - 1]
    if (prev && prev.key === key && !slot) {
      prev.parts.push(part)
      prev.count++
      if (prev.rate !== rate) prev.rate = 'mixed'
      continue
    }
    out.push({
      key,
      // The patch slot runs every absorbed loop; name it after them.
      name: slot ? absorbed.map((p) => p.label).join(', ') || 'rAF' : key,
      note: slot
        ? 'not ours, now on the clock'
        : (NOTES[key] ?? fallbackNote(e.order, e.fps)),
      count: 1,
      order: e.order,
      rate,
      parts: [part],
      patched: slot,
      ghost: false,
    })
  }
  for (const name of offClock) {
    out.push({
      key: `off:${name}`,
      name,
      note: 'its own loop',
      count: 1,
      order: Number.NaN,
      rate: 'own loop',
      parts: [],
      patched: false,
      ghost: true,
    })
  }
  return out
}

function signature(entries: Entry[]) {
  let text = ''
  for (const e of entries) text += `${e.key}×${e.count}|`
  return text
}

Tempus.add(
  () => {
    // The display's rate, from the median of the last frames.
    const sorted = Array.from(deltas).filter((d) => d > 0)
    if (sorted.length > 8) {
      sorted.sort((a, b) => a - b)
      hz = 1000 / (sorted[sorted.length >> 1] as number)
    }
    latest = read()
    if (phase !== 'wait' && signature(latest) !== route) routeChanged = true
  },
  { fps: 10, order: 50, label: 'profile' }
)

// --- the replay ---------------------------------------------------------------

function start() {
  const k = replay++
  route = signature(latest)
  routeChanged = false
  let sum = 0
  rows = latest.map((e) => {
    let ms = 0
    let runs = false
    let canSkip = e.parts.length > 0
    for (const part of e.parts) {
      if (part.every === 1) canSkip = false
      if (k % part.every === 0) {
        ms += part.avg
        runs = true
      }
    }
    const id = `${e.key}×${e.count}`
    const best = bestSplit.get(id)
    let delta: number | null = null
    let gold = false
    if (runs) {
      if (best !== undefined) {
        delta = ms - best
        gold = delta < -EPSILON
      }
      if (best === undefined || ms < best) bestSplit.set(id, ms)
      sum += ms
    }
    return { ...e, ms, runs, canSkip, delta, gold, a: 0, b: 0, at: 0, dur: 0 }
  })
  total = sum
  let at = 0
  let acc = 0
  for (const r of rows) {
    r.a = total ? acc / total : 0
    acc += r.ms
    r.b = total ? acc / total : 0
    r.at = at
    r.dur = r.ghost
      ? 0
      : r.runs
        ? STEP_MS + RUN_MS * (total ? r.ms / total : 0)
        : SKIP_MS
    at += r.dur
  }
  runLength = at
  release ??= hold()
  rowsDirty = true
  newBest = false
  clock = 0
  if (reducedMotion.matches) {
    finish()
  } else {
    phase = 'run'
    active = 0
    progress = 0
    shown = 0
  }
}

function finish() {
  phase = 'done'
  clock = 0
  active = rows.length
  shown = total
  const best = bestRun.get(route)
  newBest = best !== undefined && total < best - EPSILON
  if (best === undefined || total < best) bestRun.set(route, total)
  statsDirty = true
}

function shouldPlay() {
  return (
    holdCount() > (release ? 1 : 0) || performance.now() - activity.at < KEEP_MS
  )
}

function goldAt(index: number) {
  // From the split's time on a wide panel, from its segment on a phone.
  const r = rows[index] as Row
  if (geometry.rowHeight > 0) {
    burst(geometry.timeX, geometry.rowsTop + (index + 0.5) * geometry.rowHeight)
  } else {
    burst(
      instrument.barLeft + ((r.a + r.b) / 2) * instrument.barWidth,
      instrument.barTop + instrument.barHeight / 2
    )
  }
}

Tempus.add(
  ({ deltaTime }) => {
    // Count the run that just ended. Tempus.usage is its script time as a
    // share of its frame.
    if (prevDelta > 0) {
      tally.attempts++
      if (Tempus.usage * prevDelta > BUDGET) tally.late++
      deltas[deltaHead] = prevDelta
      deltaHead = (deltaHead + 1) % deltas.length
    }
    prevDelta = deltaTime

    if (stepsDirty) {
      stepsDirty = false
      const y = scroll.y
      const next = ranges.find((r) => y >= r.y0 && y < r.y1)?.name ?? ''
      if (next !== step) {
        step = next
        litDirty = true
        if (step) for (const listener of stepListeners) listener(step)
      }
    }

    const dt = Math.min(deltaTime || 16.67, 100)
    if (phase === 'wait') {
      if (tally.attempts > 20 && latest.length > 0) start()
    } else if (routeChanged) {
      start()
    } else if (phase === 'run') {
      clock += dt
      while (active < rows.length) {
        const r = rows[active] as Row
        if (clock < r.at + r.dur) break
        if (r.gold) goldAt(active)
        active++
      }
      const r = rows[active]
      if (r) {
        progress = r.dur ? (clock - r.at) / r.dur : 1
        shown = (r.a + (r.b - r.a) * progress) * total
      } else {
        finish()
      }
    } else if (phase === 'done') {
      clock += dt
      if (clock >= (reducedMotion.matches ? STILL_MS : DONE_MS)) {
        if (shouldPlay()) {
          start()
        } else {
          phase = 'rest'
          release?.()
          release = undefined
        }
      }
    } else if (shouldPlay()) {
      start()
    }

    const r = rows[Math.min(active, rows.length - 1)]
    instrument.playheadX =
      instrument.barLeft +
      (r ? r.a + (r.b - r.a) * (active < rows.length ? progress : 1) : 0) *
        instrument.barWidth
  },
  { order: 0, label: 'animate' }
)

// --- the panel ----------------------------------------------------------------

function span(className: string, text = '') {
  const el = document.createElement('span')
  el.className = className
  el.textContent = text
  return el
}

function build() {
  builtRoute = route
  rowEls = []
  fillEls = []
  segEls = []
  rowClass = []
  filling = -1
  const items = rows.map((r, index) => {
    const li = document.createElement('li')
    const who = span('who')
    const name = document.createElement('b')
    name.textContent = r.count > 1 ? `${r.name} ×${r.count}` : r.name
    who.append(name, span('why', r.note))
    const fill = span('fill')
    li.append(span('n', String(index + 1)), who, span('d'), span('t'), fill)
    rowEls.push(li)
    fillEls.push(fill)
    return li
  })
  listEl.replaceChildren(...items)
  segsEl.replaceChildren(
    ...rows.map(() => {
      const seg = document.createElement('span')
      segEls.push(seg)
      return seg
    })
  )
}

function write() {
  if (builtRoute !== route) build()
  rows.forEach((r, i) => {
    const row = rowEls[i] as HTMLElement
    const delta = row.children[2] as HTMLElement
    const time = row.children[3] as HTMLElement
    time.textContent = r.ghost
      ? 'off the clock'
      : r.runs
        ? r.ms.toFixed(3)
        : 'skip'
    delta.textContent =
      r.delta === null
        ? ''
        : `${r.delta < 0 ? '−' : '+'}${Math.abs(r.delta).toFixed(3)}`
    const seg = segEls[i] as HTMLElement
    seg.style.flexGrow = r.runs && total ? String(r.ms / total) : '0'
  })
  // The run's share of the frame, for the lens between the two bars.
  frameEl.style.setProperty(
    '--sliver',
    `${Math.min(100, Math.max(0.8, (total / BUDGET) * 100)).toFixed(2)}%`
  )
}

function paint() {
  const lit = STEPS[step]?.lit
  rows.forEach((r, i) => {
    const state =
      phase === 'run' && i >= active ? (i === active ? 'on' : 'next') : 'done'
    const name = `is-${state}${r.runs ? '' : ' is-skip'}${r.gold ? ' is-gold' : ''}${lit?.(r) ? ' is-lit' : ''}${r.ghost ? ' is-ghost' : ''}`
    if (rowClass[i] === name) return
    rowClass[i] = name
    ;(rowEls[i] as HTMLElement).className = name
    ;(segEls[i] as HTMLElement).className = name
  })
}

function caption() {
  if (paused) return 'paused · nothing moves, so nothing runs'
  const about = STEPS[step]
  if (about) return about.say(rows)
  if (phase === 'run') {
    const r = rows[active]
    if (r)
      return r.runs ? `${r.name} · ${r.note}` : `${r.name} · sits this run out`
  }
  if (phase === 'wait') return 'timing this page'
  if (reducedMotion.matches || !total)
    return 'finished · last 60 runs, averaged'
  const slower = Number((runLength / total).toPrecision(2))
  return `finished · last 60 runs, slowed ${thousands.format(slower)}×`
}

Tempus.add(
  ({ time }) => {
    if (tally.attempts !== last.attempt) {
      last.attempt = tally.attempts
      attemptEl.textContent = thousands.format(tally.attempts)
    }
    if (tally.late !== last.late) {
      last.late = tally.late
      lateEl.textContent = thousands.format(tally.late)
      lateEl.classList.toggle('is-late', tally.late > 0)
    }

    if (rowsDirty) {
      rowsDirty = false
      write()
      litDirty = true
    }
    if (rows.length > 0) {
      if (litDirty) {
        litDirty = false
        rowClass = []
        panel.dataset.step = step
      }
      paint()
      // Only the split being replayed has a moving part.
      const moving = phase === 'run' && active < rows.length ? active : -1
      if (filling !== moving) {
        fillEls[filling]?.style.removeProperty('transform')
        filling = moving
      }
      if (moving >= 0) {
        ;(fillEls[moving] as HTMLElement).style.transform =
          `scaleX(${progress.toFixed(3)})`
      }
    }

    const ms = shown.toFixed(3)
    if (ms !== last.ms) {
      last.ms = ms
      msEl.textContent = ms
      const run = `scaleX(${Math.min(1, shown / BUDGET).toFixed(4)})`
      if (run !== last.run) {
        last.run = run
        runEl.style.transform = run
      }
    }
    const late = shown > BUDGET
    const spare = late
      ? `${(shown - BUDGET).toFixed(2)} ms late`
      : `${(BUDGET - shown).toFixed(2)} ms ${phase === 'run' ? 'left' : 'to spare'}`
    if (spare !== last.spare) {
      last.spare = spare
      spareEl.textContent = spare
      panel.toggleAttribute('data-late', late)
    }
    if (statsDirty) {
      statsDirty = false
      panel.toggleAttribute('data-best', newBest)
      bestEl.textContent = (bestRun.get(route) ?? total).toFixed(3)
      let sum = 0
      for (const r of rows) {
        if (r.canSkip || r.ghost) continue
        sum += bestSplit.get(`${r.key}×${r.count}`) ?? r.ms
      }
      sobEl.textContent = sum.toFixed(3)
    } else if (phase === 'run' && panel.hasAttribute('data-best')) {
      panel.removeAttribute('data-best')
    }

    const now = caption()
    if (now !== last.now) {
      last.now = now
      nowEl.textContent = now
    }
    drawParticles(time)
  },
  { order: 1, label: 'render' }
)

// --- outside the loop ---------------------------------------------------------

function measurePanel() {
  const head = panel.getBoundingClientRect()
  const bar = segsEl.getBoundingClientRect()
  instrument.barLeft = bar.left - head.left
  instrument.barWidth = bar.width
  instrument.barTop = bar.top - head.top
  instrument.barHeight = bar.height
  // The list is hidden on a phone: its rows then have no height.
  const first = rowEls[0]?.getBoundingClientRect()
  geometry.rowHeight = first?.height ?? 0
  geometry.rowsTop = first ? first.top - head.top : 0
  geometry.timeX = first ? first.right - head.left - 28 : 0
}

let seenWidth = 0
let seenHeight = 0
function measure() {
  measureScroll()
  const line = window.innerHeight * READ_LINE
  ranges = [...document.querySelectorAll<HTMLElement>('.step')].map((el) => {
    const rect = el.getBoundingClientRect()
    const top = rect.top + window.scrollY - line
    return { name: el.dataset.step ?? '', y0: top, y1: top + rect.height }
  })
  measurePanel()
  stepsDirty = true
  // A new window size counts as input; a change in the page's height does not.
  if (window.innerWidth !== seenWidth || window.innerHeight !== seenHeight) {
    seenWidth = window.innerWidth
    seenHeight = window.innerHeight
    activity.at = performance.now()
  }
  wake()
}

scroll.onChange(() => {
  stepsDirty = true
})

onSleep((asleep) => {
  paused = asleep
  panel.toggleAttribute('data-paused', asleep)
  // Written here because the loop that would write it has stopped.
  if (asleep) {
    last.now = caption()
    nowEl.textContent = last.now
  }
})

const resizeObserver = new ResizeObserver(measure)
resizeObserver.observe(document.body)
// The list grows when its rows are first built, which moves nothing else.
resizeObserver.observe(listEl)
document.fonts?.ready.then(measure)
