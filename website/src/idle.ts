// `idle`: optional work that only runs in spare frame time.
//
// Runs last in the frame (order 10). Once the page has loaded, the first
// frame with more than IDLE_MS left in its budget starts loading the profiler
// chunk, so the "Open the profiler" button never waits on the network. Until
// then the callback holds the loop open; afterwards it does nothing.

import Tempus from 'tempus'
import { hold } from './loop'

const IDLE_MS = 4

let profiler: Promise<typeof import('tempus/profiler')> | undefined

export function loadProfiler() {
  profiler ??= import('tempus/profiler')
  return profiler
}

const status = document.getElementById('idle-state')
const release = hold()
let done = false

Tempus.add(
  ({ budget }) => {
    if (done || document.readyState !== 'complete') return
    const left = budget()
    if (left <= IDLE_MS) return
    done = true
    release()
    const startedAt = performance.now()
    loadProfiler().then(() => {
      if (status) {
        status.textContent = `On this visit, idle work started loading the profiler ${(startedAt / 1000).toFixed(2)} s after the page started loading, in a frame that still had ${left.toFixed(1)} ms to spare. Its button now opens without waiting.`
      }
    })
  },
  { order: 10, label: 'idle' }
)
