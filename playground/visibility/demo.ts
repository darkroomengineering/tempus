// Visibility-aware callbacks demo: 24 cards, each with its own Tempus callback
// doing deliberately expensive work. With `visibility` gating on, only the cards
// on screen run; the rest are paused and show up as "paused" in the profiler.
// Each card's hand is driven by deltaTime, so a clean resume means the hand
// continues from where it stopped instead of jumping ahead.

import Tempus from 'tempus'
import { profiler } from 'tempus/profiler'

const COUNT = 24

const grid = document.querySelector<HTMLElement>('#grid')!
const gateInput = document.querySelector<HTMLInputElement>('#gate')!
const runningEl = document.querySelector<HTMLElement>('#running')!

function busyWork(ms: number) {
  const end = performance.now() + ms
  while (performance.now() < end) {
    // spin
  }
}

type Card = {
  element: HTMLElement
  hand: HTMLElement
  info: HTMLElement
  angle: number
  ranThisFrame: boolean
  remove?: () => void
}

const cards: Card[] = []

for (let i = 0; i < COUNT; i++) {
  const element = document.createElement('div')
  element.className = 'card'
  element.innerHTML = `<div class="dial"><div class="hand"></div></div>
    <div class="meta"><b>#${i}</b><span class="info"></span></div>`
  grid.appendChild(element)
  cards.push({
    element,
    hand: element.querySelector('.hand')!,
    info: element.querySelector('.info')!,
    angle: 0,
    ranThisFrame: false,
  })
}

function subscribe(gated: boolean) {
  cards.forEach((card, i) => {
    card.remove?.()
    card.remove = Tempus.add(
      ({ deltaTime }) => {
        busyWork(0.25)
        // 90°/s, independent of frame rate.
        card.angle = (card.angle + deltaTime * 0.09) % 360
        card.hand.style.transform = `rotate(${card.angle}deg)`
        card.info.textContent = `Δ ${deltaTime.toFixed(1)}ms`
        card.ranThisFrame = true
      },
      {
        label: `card ${i}`,
        visibility: gated
          ? { element: card.element, rootMargin: '0px' }
          : false,
      }
    )
  })
}

subscribe(gateInput.checked)
gateInput.addEventListener('change', () => subscribe(gateInput.checked))

// HUD: how many card callbacks actually ran this frame. Runs last.
Tempus.add(
  () => {
    let running = 0
    for (const card of cards) {
      if (card.ranThisFrame) running++
      card.element.classList.toggle('paused', !card.ranThisFrame)
      card.ranThisFrame = false
    }
    runningEl.textContent = `${running} / ${COUNT} callbacks running`
  },
  { order: Number.POSITIVE_INFINITY, label: 'hud' }
)

profiler({ corner: 'bottom-right' })
