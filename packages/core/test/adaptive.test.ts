import { beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { TempusState } from '../src/types'

// Tempus checks for `window` at import time and drives itself with rAF, so
// stub a deterministic browser: a manual rAF queue and a fake clock that
// callbacks advance to simulate their own cost.
let now = 0
let pending: FrameRequestCallback[] = []
let handle = 0

const g = globalThis as unknown as Record<string, unknown>
g.window = globalThis
g.requestAnimationFrame = (cb: FrameRequestCallback) => {
  pending.push(cb)
  return ++handle
}
g.cancelAnimationFrame = () => {
  pending = []
}
performance.now = () => now

let Tempus: typeof import('../src/tempus').Tempus

beforeAll(async () => {
  ;({ Tempus } = await import('../src/tempus'))
})

const FRAME = 1000 / 60
// Display refresh interval; tests that emulate another display change it.
let vsync = FRAME

// Advance to the next vsync, like a real display: a frame that overran its
// slot pushes the next callback to the following vsync. `jitter` offsets the
// timestamp the way a real compositor's does.
function frame(jitter = 0) {
  now = (Math.floor(now / vsync + 1e-9) + 1) * vsync + jitter
  const queue = pending
  pending = []
  for (const cb of queue) cb(now)
}

function frames(n: number) {
  for (let i = 0; i < n; i++) frame()
}

// A callback that "costs" `ms()` of main-thread time each run.
function costly(ms: () => number, onRun?: (state: TempusState) => void) {
  return (state: TempusState) => {
    now += ms()
    onRun?.(state)
  }
}

const cleanups: (() => void)[] = []
function add(...args: Parameters<typeof Tempus.add>) {
  const off = Tempus.add(...args)
  if (off) cleanups.push(off)
  return off
}

beforeEach(() => {
  for (const off of cleanups.splice(0)) off()
  Tempus.adaptive = { high: 0.9, low: 0.75, downFrames: 6, upFrames: 60 }
  Tempus.targetFps = 60
  vsync = FRAME
  Tempus.restart()
  // The first frame has deltaTime 0; the rest lets the load measured during
  // the previous test fade out.
  frames(60)
})

describe('adaptive quality', () => {
  test('is a no-op without adaptive callbacks', () => {
    let runs = 0
    add(
      costly(
        () => 30,
        () => runs++
      )
    )
    frames(100)
    expect(runs).toBe(100)
    expect(Tempus.adaptiveLevel).toBe(0)
  })

  test('throttles adaptive callbacks when over budget, not the others', () => {
    let critical = 0
    let decorative = 0
    add(
      costly(
        () => 6,
        () => critical++
      )
    )
    add(
      costly(
        () => 12,
        () => decorative++
      ),
      { adaptive: true }
    )

    frames(120)

    // 18ms of work on a 16.7ms budget: it must have degraded...
    expect(Tempus.adaptiveLevel).toBeGreaterThan(0)
    // ...the non-adaptive callback still ran every frame...
    expect(critical).toBe(120)
    // ...and the adaptive one ran noticeably less.
    expect(decorative).toBeLessThan(90)
  })

  test('reports the accumulated deltaTime when frames are skipped', () => {
    const runs: { time: number; deltaTime: number }[] = []
    add(
      costly(
        () => 20,
        ({ time, deltaTime }) => runs.push({ time, deltaTime })
      ),
      { adaptive: true }
    )

    frames(200)

    expect(Tempus.adaptiveLevel).toBeGreaterThan(0)
    // Once degraded, deltaTime spans more than one frame and always equals
    // the time since the callback last ran.
    const [prev, last] = runs.slice(-2)
    expect(last!.deltaTime).toBeGreaterThan(FRAME * 1.5)
    expect(last!.deltaTime).toBeCloseTo(last!.time - prev!.time, 5)
  })

  test('respects the minFps floor', () => {
    add(
      costly(() => 40),
      { adaptive: { minFps: 30 } }
    )
    frames(300)
    // 60fps display / 30fps floor = divisor 2 at most => level 1.
    expect(Tempus.adaptiveLevel).toBe(1)
    const info = Tempus.inspect().find((i) => i.divisor !== undefined)
    expect(info?.divisor).toBe(2)
  })

  test('defaults to a quarter of the rate at most', () => {
    add(
      costly(() => 100),
      { adaptive: true }
    )
    frames(400)
    expect(Tempus.adaptiveLevel).toBe(3)
  })

  test('recovers when load drops, and does not flap', () => {
    let cost = 24
    add(
      costly(() => cost),
      { adaptive: true }
    )
    frames(150)
    expect(Tempus.adaptiveLevel).toBeGreaterThan(0)

    // 7ms per run fits at full rate (< 0.75 * 16.7ms): it should climb back.
    cost = 7
    frames(400)
    expect(Tempus.adaptiveLevel).toBe(0)
  })

  test('holds a level instead of oscillating near the threshold', () => {
    // 14ms per run: over `high` (15ms) never, but at full rate it is above
    // `low` (12.5ms), so once degraded it must stay degraded.
    let cost = 30
    add(
      costly(() => cost),
      { adaptive: true }
    )
    frames(150)
    expect(Tempus.adaptiveLevel).toBeGreaterThan(0)

    cost = 14
    const levels: number[] = []
    for (let i = 0; i < 600; i++) {
      frame()
      levels.push(Tempus.adaptiveLevel)
    }
    let changes = 0
    for (let i = 1; i < levels.length; i++) {
      if (levels[i] !== levels[i - 1]) changes++
    }
    // It may settle once, but must not keep bouncing.
    expect(changes).toBeLessThanOrEqual(2)
    expect(levels.at(-1)).toBeGreaterThan(0)
  })

  test('works with throttled buckets', () => {
    add(
      costly(() => 40),
      { fps: 30, adaptive: { minFps: 10 } }
    )
    frames(300)
    // 30fps bucket / 10fps floor => divisor 3 at most.
    const info = Tempus.inspect().find((i) => i.divisor !== undefined)
    expect(info?.divisor).toBe(3)
  })

  // Regression tests for the review of the first prototype.
  describe('controller', () => {
    function maxLevelOver(n: number, each?: (i: number) => void) {
      let max = 0
      for (let i = 0; i < n; i++) {
        each?.(i)
        frame()
        max = Math.max(max, Tempus.adaptiveLevel)
      }
      return max
    }

    test('a single long frame does not degrade', () => {
      let hitch = false
      add(
        costly(() => {
          if (!hitch) return 12
          hitch = false
          return 200
        })
      )
      add(
        costly(() => 0.5),
        { adaptive: true }
      )
      frames(120)
      expect(Tempus.adaptiveLevel).toBe(0)

      hitch = true
      expect(maxLevelOver(300)).toBe(0)
    })

    test('a hitch in the adaptive callback itself does not degrade', () => {
      let hitch = false
      add(costly(() => 8))
      add(
        costly(() => {
          if (!hitch) return 2
          hitch = false
          return 200
        }),
        { adaptive: true }
      )
      frames(120)
      hitch = true
      expect(maxLevelOver(300)).toBe(0)
    })

    test('does not overshoot the level that fits', () => {
      // 28ms at 1 frame in 2 averages 14ms, under `high`: level 1 is enough.
      add(
        costly(() => 28),
        { adaptive: true }
      )
      expect(maxLevelOver(600)).toBe(1)
    })

    test('keeps degrading while the average is still over budget', () => {
      // Creeps from 20ms to 33ms. At level 1 that averages 16.5ms, over
      // `high`, even though every other frame is light.
      let cost = 20
      add(
        costly(() => cost),
        { adaptive: true }
      )
      frames(120)
      expect(Tempus.adaptiveLevel).toBe(1)
      for (let i = 0; i < 300; i++) {
        cost = Math.min(33, cost + 0.1)
        frame()
      }
      expect(Tempus.adaptiveLevel).toBe(2)
    })

    test('restores callbacks in throttled buckets', () => {
      let base = 14
      add(costly(() => base))
      add(
        costly(() => 10),
        { fps: 30, adaptive: true }
      )
      frames(300)
      expect(Tempus.adaptiveLevel).toBeGreaterThan(0)

      // 3ms + 10ms on every other frame is 8ms a frame: plenty of headroom.
      base = 3
      frames(600)
      expect(Tempus.adaptiveLevel).toBe(0)
    })

    test('staggers degraded callbacks across frames', () => {
      let ranThisFrame = 0
      let worst = 0
      add(
        () => {
          ranThisFrame = 0
        },
        { order: -1 }
      )
      add(costly(() => 5))
      add(
        costly(
          () => 10,
          () => ranThisFrame++
        ),
        { adaptive: true }
      )
      add(
        costly(
          () => 10,
          () => ranThisFrame++
        ),
        { adaptive: true }
      )
      frames(120)
      expect(Tempus.adaptiveLevel).toBe(1)
      for (let i = 0; i < 60; i++) {
        frame()
        worst = Math.max(worst, ranThisFrame)
      }
      // One of the two per frame, never both together.
      expect(worst).toBe(1)
    })

    test('starts clean after the last adaptive callback is removed', () => {
      const off = add(
        costly(() => 30),
        { adaptive: true }
      )
      frames(7) // over budget, but not for long enough to degrade
      expect(Tempus.adaptiveLevel).toBe(0)
      off?.()
      frames(100)

      add(
        costly(() => 1),
        { adaptive: true }
      )
      expect(maxLevelOver(30)).toBe(0)
    })

    test('works out the minFps floor from targetFps, not the measured rate', () => {
      // targetFps stays 60 on a 120Hz display: the floor is worked out from
      // targetFps (60 / 30 => divisor 2), not from the measured frame rate,
      // which swings between heavy and light frames and wobbles with jitter.
      vsync = 1000 / 120
      frames(60)
      add(
        costly(() => 70),
        { adaptive: { minFps: 30 } }
      )
      frames(300)
      expect(Tempus.adaptiveLevel).toBe(1)
      for (let i = 0; i < 300; i++) {
        frame(i % 2 ? 0.05 : -0.05)
        expect(Tempus.adaptiveLevel).toBe(1)
      }
    })

    test('restart() resets the level', () => {
      add(
        costly(() => 100),
        { adaptive: true }
      )
      frames(300)
      expect(Tempus.adaptiveLevel).toBe(3)
      Tempus.restart()
      expect(Tempus.adaptiveLevel).toBe(0)
    })
  })
})
