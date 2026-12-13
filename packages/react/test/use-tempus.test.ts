import { beforeEach, expect, mock, test } from 'bun:test'

// Run the hook without a renderer: effects fire immediately and record their
// dependency list, and Tempus.add is replaced by a spy.
let deps: unknown[] | undefined
mock.module('react', () => ({
  useRef: (value: unknown) => ({ current: value }),
  useEffect: (effect: () => void, list?: unknown[]) => {
    deps = list
    effect()
  },
}))

const add = mock((_callback: unknown, _options?: unknown) => () => {})
mock.module('tempus', () => ({ default: { add } }))

const { useTempus } = await import('../src/use-tempus')

beforeEach(() => {
  add.mockClear()
  deps = undefined
})

test('forwards every option to Tempus.add', () => {
  useTempus(() => {}, { order: 2, fps: 30, label: 'x', adaptive: true })
  expect(add.mock.calls[0]?.[1]).toMatchObject({
    order: 2,
    fps: 30,
    label: 'x',
    adaptive: { minFps: undefined },
  })
})

test('forwards the adaptive floor', () => {
  useTempus(() => {}, { adaptive: { minFps: 30 } })
  expect(add.mock.calls[0]?.[1]).toMatchObject({ adaptive: { minFps: 30 } })
})

test('is not adaptive unless asked', () => {
  useTempus(() => {})
  expect(add.mock.calls[0]?.[1]).toMatchObject({ adaptive: false })
})

test('an inline adaptive object does not resubscribe on every render', () => {
  useTempus(() => {}, { adaptive: { minFps: 30 } })
  const first = deps
  useTempus(() => {}, { adaptive: { minFps: 30 } })
  expect(deps).toEqual(first!)
  expect(deps?.every((dep) => typeof dep !== 'object')).toBe(true)
})
