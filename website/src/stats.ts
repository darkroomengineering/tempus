// `stats`: the live figures under the hero, for this page's own loop.
//
// Runs every frame while the figures are on screen and adds up two numbers:
// the frame's length and the script time Tempus measured for the frame before
// (Tempus.usage is that time as a share of the frame). Every WRITE_MS it
// writes the averages, and the number of callbacks from Tempus.inspect().

import Tempus from 'tempus'
import { hold, onState, whileVisible } from './loop'

const WRITE_MS = 250
// A frame longer than this is a tab coming back, not a frame.
const GAP_MS = 100

const strip = document.getElementById('strip')
const stateEl = document.getElementById('st-state')
const countEl = document.getElementById('st-count')
const msEl = document.getElementById('st-ms')
const shareEl = document.getElementById('st-share')
const fpsEl = document.getElementById('st-fps')

const RUNNING = 'This page runs on Tempus. Measured live:'
const PAUSED = 'Paused with Tempus.pause(). Nothing on this page is running.'

function write(el: HTMLElement | null, text: string) {
  if (el && el.textContent !== text) el.textContent = text
}

if (strip) {
  let frames = 0
  let elapsed = 0
  let script = 0
  let previousDelta = 0
  let lastWrite = 0
  let stop: (() => void) | undefined

  whileVisible(
    strip,
    () => {
      const release = hold()
      frames = elapsed = script = previousDelta = 0
      const remove = Tempus.add(
        ({ time, deltaTime }) => {
          if (previousDelta > 0 && previousDelta < GAP_MS) {
            frames++
            elapsed += previousDelta
            script += Tempus.usage * previousDelta
          }
          previousDelta = deltaTime
          if (time - lastWrite < WRITE_MS || frames === 0) return
          lastWrite = time

          let count = 0
          for (const entry of Tempus.inspect()) {
            // The slot Tempus.patch() adds stands for the loops it absorbed,
            // which are listed themselves.
            if (entry.source === 'add' && entry.label === 'tempus') continue
            count++
          }
          write(countEl, count.toLocaleString('en-US'))
          write(msEl, `${(script / frames).toFixed(2)} ms`)
          write(shareEl, `${((script / elapsed) * 100).toFixed(1)}% of a frame`)
          write(fpsEl, `${Math.round((frames / elapsed) * 1000)} fps`)
          frames = elapsed = script = 0
        },
        { order: 20, label: 'stats' }
      )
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

  onState((state) => {
    strip.toggleAttribute('data-paused', state === 'paused')
    write(stateEl, state === 'paused' ? PAUSED : RUNNING)
    // Restarting rewinds Tempus's time to 0.
    lastWrite = 0
    previousDelta = 0
  })
}
