// The visitor's own splits: when they first reached each section.
//
// Reading the page is a run too. Each section's kicker gets the time since
// the page started loading, written once, the first time the reading line
// enters it. The results line gets the time it was first read.

import { onStep } from './timer'

function clockTime(ms: number) {
  const seconds = ms / 1000
  const minutes = Math.floor(seconds / 60)
  return `${minutes}:${(seconds % 60).toFixed(2).padStart(5, '0')}`
}

const seen = new Set<string>()
onStep((name) => {
  if (seen.has(name)) return
  seen.add(name)
  const el = document.querySelector(`.step[data-step="${name}"] .at`)
  if (el) el.textContent = `you · ${clockTime(performance.now())}`
})

const you = document.getElementById('you')
if (you) {
  // "Reached" means the line is well inside the window, not at its edge.
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      you.textContent = clockTime(performance.now())
      observer.disconnect()
    },
    { rootMargin: '0px 0px -30% 0px' }
  )
  observer.observe(you)
}
