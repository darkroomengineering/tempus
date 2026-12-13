import { afterEach, describe, expect, test } from 'bun:test'
import Tempus from '../index'
import {
  breakIntersectionObserver,
  createElement,
  fakeDocument,
  frame,
  observers,
  setIntersecting,
} from './fake-dom'

const cleanups: (() => void)[] = []

function track(options: Parameters<typeof Tempus.add>[1]): {
  deltas: number[]
  remove: () => void
} {
  const deltas: number[] = []
  const remove = Tempus.add(({ deltaTime }) => {
    deltas.push(deltaTime)
  }, options)!
  cleanups.push(remove)
  return { deltas, remove }
}

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
  fakeDocument.setHidden(false)
})

// Warm the loop up so deltaTime is non-zero from here on.
frame()
frame()

describe('visibility: Element', () => {
  test('stays paused until the element is reported on screen', () => {
    const element = createElement()
    const { deltas } = track({ visibility: element })

    frame()
    frame()
    expect(deltas).toEqual([])

    setIntersecting(element, true)
    frame()
    expect(deltas.length).toBe(1)
  })

  // Note: this would hold even without the resume clamp. deltaTime is tracked
  // per fps bucket, and the bucket keeps ticking while one of its callbacks
  // is paused. The clamp is what the hidden-page test below exercises.
  test('pauses off screen and resumes with one frame of deltaTime', () => {
    const element = createElement()
    const { deltas } = track({ visibility: element })
    setIntersecting(element, true)

    frame(16)
    frame(16)
    expect(deltas).toEqual([16, 16])

    setIntersecting(element, false)
    for (let i = 0; i < 30; i++) frame(16)
    expect(deltas.length).toBe(2)

    setIntersecting(element, true)
    frame(16)
    frame(16)
    expect(deltas).toEqual([16, 16, 16, 16])
  })

  test('ungated callbacks keep running', () => {
    const element = createElement()
    const gated = track({ visibility: element })
    const always = track({})

    frame()
    frame()
    expect(gated.deltas.length).toBe(0)
    expect(always.deltas.length).toBe(2)
  })

  test('shares one observer per rootMargin/threshold and cleans up', () => {
    const before = observers.length
    const a = createElement()
    const b = createElement()
    const one = track({ visibility: a })
    const two = track({ visibility: b })
    const three = track({ visibility: { element: a, rootMargin: '100px' } })

    expect(observers.length).toBe(before + 2)

    one.remove()
    two.remove()
    expect(observers.length).toBe(before + 1)
    three.remove()
    expect(observers.length).toBe(before)
  })

  test('a second callback on an already-visible element runs right away', () => {
    const element = createElement()
    track({ visibility: element })
    setIntersecting(element, true)

    const { deltas } = track({ visibility: element })
    frame()
    expect(deltas.length).toBe(1)
  })

  test('threshold: runs only while enough of the element is on screen', () => {
    const element = createElement()
    const { deltas } = track({ visibility: { element, threshold: 0.5 } })

    setIntersecting(element, true, 0.2)
    frame()
    expect(deltas.length).toBe(0)

    setIntersecting(element, true, 0.5)
    frame()
    expect(deltas.length).toBe(1)

    setIntersecting(element, true, 0.4)
    frame()
    expect(deltas.length).toBe(1)
  })

  test('invalid observer options throw and leave nothing registered', () => {
    const rows = Tempus.inspect().length
    const restore = breakIntersectionObserver()
    try {
      expect(() =>
        Tempus.add(() => {}, {
          visibility: { element: createElement(), rootMargin: 'nope' },
        })
      ).toThrow()
    } finally {
      restore()
    }
    expect(fakeDocument.listenerCount).toBe(0)
    expect(Tempus.inspect().length).toBe(rows)
  })

  test('unsubscribing twice is safe', () => {
    const before = observers.length
    const { remove } = track({ visibility: createElement() })
    remove()
    remove()
    expect(observers.length).toBe(before)
  })

  test('respects order across gated and ungated callbacks', () => {
    const element = createElement()
    const calls: string[] = []
    cleanups.push(
      Tempus.add(() => calls.push('b'), { order: 1 })!,
      Tempus.add(() => calls.push('a'), { order: -1, visibility: element })!
    )
    setIntersecting(element, true)
    frame()
    expect(calls).toEqual(['a', 'b'])
  })
})

describe('visibility: true (page)', () => {
  test('pauses while the page is hidden and clamps the resume delta', () => {
    const { deltas } = track({ visibility: true })
    frame(16)
    expect(deltas).toEqual([16])

    // Browsers mostly stop rAF in hidden tabs; when frames still come in, the
    // callback must not run.
    fakeDocument.setHidden(true)
    frame(1000)
    expect(deltas).toEqual([16])

    // Coming back, the frame's own delta spans the hidden gap.
    fakeDocument.setHidden(false)
    frame(5000)
    expect(deltas).toEqual([16, 16])
  })

  test('element gates also pause on a hidden page unless page: false', () => {
    const element = createElement()
    const withPage = track({ visibility: element })
    const withoutPage = track({ visibility: { element, page: false } })
    setIntersecting(element, true)

    fakeDocument.setHidden(true)
    frame()
    expect(withPage.deltas.length).toBe(0)
    expect(withoutPage.deltas.length).toBe(1)
  })

  test('removes the visibilitychange listener when nothing needs it', () => {
    const a = track({ visibility: true })
    const b = track({ visibility: true })
    expect(fakeDocument.listenerCount).toBe(1)
    a.remove()
    expect(fakeDocument.listenerCount).toBe(1)
    b.remove()
    expect(fakeDocument.listenerCount).toBe(0)
  })
})

describe('throttled buckets', () => {
  test('a throttled callback resumes with its own interval, not the gap', () => {
    const element = createElement()
    const { deltas } = track({ visibility: element, fps: 30 })
    setIntersecting(element, true)
    for (let i = 0; i < 10; i++) frame(16)
    expect(deltas.length).toBeGreaterThan(0)
    for (const d of deltas.slice(1)) expect(d).toBeLessThanOrEqual(48)

    setIntersecting(element, false)
    for (let i = 0; i < 60; i++) frame(16)
    const before = deltas.length

    setIntersecting(element, true)
    for (let i = 0; i < 4; i++) frame(16)
    const resumed = deltas.slice(before)
    expect(resumed.length).toBeGreaterThan(0)
    expect(resumed[0]!).toBeLessThanOrEqual(1000 / 30)
  })

  test("a '50%' callback resumes with its own two-frame interval", () => {
    const { deltas } = track({ visibility: true, fps: '50%' })
    for (let i = 0; i < 6; i++) frame(16)
    expect(deltas.length).toBeGreaterThan(1)
    expect(deltas.at(-1)).toBe(32)
    const before = deltas.length

    fakeDocument.setHidden(true)
    fakeDocument.setHidden(false)
    frame(5000)
    frame(16)
    const resumed = deltas.slice(before)
    expect(resumed.length).toBe(1)
    expect(resumed[0]).toBe(32)
  })
})

describe('inspect()', () => {
  test('reports paused callbacks', () => {
    const element = createElement()
    track({ visibility: element, label: 'gated' })
    const row = () => Tempus.inspect().find((r) => r.label === 'gated')!
    expect(row().visible).toBe(false)
    setIntersecting(element, true)
    expect(row().visible).toBe(true)
  })
})

describe('no visibility option', () => {
  test('behaves as before', () => {
    const { deltas } = track({})
    frame(16)
    expect(deltas).toEqual([16])
    expect(fakeDocument.listenerCount).toBe(0)
  })
})
