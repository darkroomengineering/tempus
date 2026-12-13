// Minimal browser stand-ins so Tempus can run under `bun test`: a manually
// driven requestAnimationFrame, document.visibilityState, and an
// IntersectionObserver whose reports the test triggers by hand.
// Loaded through bunfig.toml preload, before tempus captures rAF at load.

type Listener = () => void

const rafCallbacks = new Map<number, FrameRequestCallback>()
let rafId = 0
let now = 0

class FakeElement {}

class FakeDocument {
  visibilityState: 'visible' | 'hidden' = 'visible'
  private listeners = new Set<Listener>()
  addEventListener(_type: string, fn: Listener) {
    this.listeners.add(fn)
  }
  removeEventListener(_type: string, fn: Listener) {
    this.listeners.delete(fn)
  }
  get listenerCount() {
    return this.listeners.size
  }
  setHidden(hidden: boolean) {
    this.visibilityState = hidden ? 'hidden' : 'visible'
    for (const fn of this.listeners) fn()
  }
}

export const observers: FakeIntersectionObserver[] = []

class FakeIntersectionObserver {
  elements = new Set<Element>()
  disconnected = false
  constructor(
    private callback: IntersectionObserverCallback,
    public options: IntersectionObserverInit = {}
  ) {
    observers.push(this)
  }
  observe(element: Element) {
    this.elements.add(element)
  }
  unobserve(element: Element) {
    this.elements.delete(element)
  }
  disconnect() {
    this.disconnected = true
    this.elements.clear()
    observers.splice(observers.indexOf(this), 1)
  }
  report(element: Element, isIntersecting: boolean, intersectionRatio = 0) {
    this.callback(
      [
        {
          target: element,
          isIntersecting,
          intersectionRatio: isIntersecting ? intersectionRatio || 1 : 0,
        } as IntersectionObserverEntry,
      ],
      this as unknown as IntersectionObserver
    )
  }
}

export const fakeDocument = new FakeDocument()

const g = globalThis as Record<string, unknown>
g.window = globalThis
g.document = fakeDocument
g.Element = FakeElement
g.IntersectionObserver = FakeIntersectionObserver
g.requestAnimationFrame = (cb: FrameRequestCallback) => {
  rafCallbacks.set(++rafId, cb)
  return rafId
}
g.cancelAnimationFrame = (id: number) => {
  rafCallbacks.delete(id)
}

export function createElement() {
  return new FakeElement() as unknown as Element
}

// Advance time by `ms` and flush pending rAF callbacks (one browser frame).
export function frame(ms = 16) {
  now += ms
  const batch = [...rafCallbacks.values()]
  rafCallbacks.clear()
  for (const cb of batch) cb(now)
}

// Report an element's intersection on every observer watching it. `ratio` is
// the fraction of the element on screen (defaults to all of it).
export function setIntersecting(
  element: Element,
  isIntersecting: boolean,
  ratio = 1
) {
  for (const observer of [...observers]) {
    if (observer.elements.has(element)) {
      observer.report(element, isIntersecting, ratio)
    }
  }
}

// Make `new IntersectionObserver()` throw, as browsers do for an invalid
// rootMargin or threshold. Returns a function that restores it.
export function breakIntersectionObserver() {
  const real = g.IntersectionObserver
  g.IntersectionObserver = class {
    constructor() {
      throw new SyntaxError('invalid rootMargin')
    }
  }
  return () => {
    g.IntersectionObserver = real
  }
}
