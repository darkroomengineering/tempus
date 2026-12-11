// The instrument: maps scroll position to a time inside one 16.67 ms frame.
//
// Each section.step[data-step] owns the .seg[data-step] segments with the same
// name, and splits its scroll range between them by their data-ms. A step's
// range runs while the reading line (READ_LINE of the viewport height) crosses
// the section. Ranges are measured on resize, outside the loop; the loop only
// does arithmetic on scroll.y and writes text and transforms that changed.

import Tempus from 'tempus'
import { wake } from './loop'
import { measureScroll, scroll } from './scroll'

const BUDGET = 16.67
const READ_LINE = 0.55

type Segment = {
  el: HTMLElement
  fill: HTMLElement
  name: string
  detail: string
  ms: number
  // Scroll range in px, and in ms of the frame.
  y0: number
  y1: number
  t0: number
  t1: number
  // Last written progress, so unchanged values aren't rewritten.
  written: number
}

const scrollDriven =
  CSS.supports('animation-timeline: scroll()') &&
  CSS.supports('animation-range: 10% 20%')

const msEl = document.getElementById('ms') as HTMLElement
const nowEl = document.getElementById('now') as HTMLElement

const segments: Segment[] = [
  ...document.querySelectorAll<HTMLElement>('.seg[data-step]'),
].map((el, index, all) => {
  const label = el.querySelector('b')
  const em = label?.querySelector('em')
  const ms = Number(el.dataset.ms)
  const t0 = all
    .slice(0, index)
    .reduce((sum, prev) => sum + Number(prev.dataset.ms), 0)
  return {
    el,
    fill: el.querySelector('i') as HTMLElement,
    name: label?.firstChild?.textContent?.trim() ?? '',
    detail: em?.textContent ?? '',
    ms,
    y0: 0,
    y1: 0,
    t0,
    t1: t0 + ms,
    written: -1,
  }
})

function measure() {
  measureScroll()
  const line = window.innerHeight * READ_LINE
  for (const step of document.querySelectorAll<HTMLElement>('.step')) {
    const owned = segments.filter(
      (s) => s.el.dataset.step === step.dataset.step
    )
    const total = owned.reduce((sum, s) => sum + s.ms, 0)
    const rect = step.getBoundingClientRect()
    const top = rect.top + window.scrollY - line
    let y = top
    for (const s of owned) {
      s.y0 = y
      y += (rect.height * s.ms) / total
      s.y1 = y
      if (scrollDriven) {
        const max = scroll.max || 1
        s.el.style.setProperty('--a', `${(Math.max(0, s.y0) / max) * 100}%`)
        s.el.style.setProperty('--b', `${(Math.min(max, s.y1) / max) * 100}%`)
      }
      s.written = -1
    }
  }
  dirty = true
  wake()
}

let dirty = true
let lastText = ''
let lastNow = ''

function progress(s: Segment, y: number) {
  if (y <= s.y0) return 0
  if (y >= s.y1) return 1
  return (y - s.y0) / (s.y1 - s.y0)
}

Tempus.add(
  () => {
    if (!dirty) return
    dirty = false
    const y = scroll.y

    let t = 0
    let active: Segment | undefined
    for (const s of segments) {
      const p = progress(s, y)
      if (p > 0) t = s.t0 + p * s.ms
      if (p > 0 && p < 1) active = s

      if (!scrollDriven) {
        const q = Math.round(p * 1000) / 1000
        if (q !== s.written) {
          s.written = q
          s.fill.style.transform = `translateX(${(q - 1) * 100}%)`
          s.fill.style.setProperty('--edge', q > 0 && q < 1 ? '1' : '0')
        }
      }
    }

    const text = Math.min(t, BUDGET).toFixed(2).padStart(5, '0')
    if (text !== lastText) {
      lastText = text
      msEl.textContent = text
    }
    const now = active
      ? `${active.name}${active.detail ? ` · ${active.detail}` : ''}`
      : t >= BUDGET - 0.005
        ? 'frame presented'
        : t === 0
          ? 'frame start'
          : 'between callbacks'
    if (now !== lastNow) {
      lastNow = now
      nowEl.textContent = now
    }
  },
  { label: 'readout' }
)

scroll.onChange(() => {
  dirty = true
})

if (scrollDriven) document.documentElement.classList.add('sd')

const resizeObserver = new ResizeObserver(measure)
resizeObserver.observe(document.body)
document.fonts?.ready.then(measure)
