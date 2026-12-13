import { describe, expect, test } from 'bun:test'
import { createElement } from '../../core/test/fake-dom'
import { resolveVisible } from '../src/resolve-visible'

// The hook resubscribes when `pending` or any `key` value changes, so these
// cover its gating decisions without rendering React.
describe('resolveVisible', () => {
  test('booleans and nothing pass through', () => {
    expect(resolveVisible(true)).toEqual({
      pending: false,
      visible: true,
      key: [true],
    })
    expect(resolveVisible(undefined).visible).toBeUndefined()
    expect(resolveVisible(undefined).pending).toBe(false)
  })

  test('an element passes through', () => {
    const element = createElement()
    const resolved = resolveVisible(element)
    expect(resolved.pending).toBe(false)
    expect(resolved.visible).toBe(element)
  })

  test('an empty ref is pending, not ungated', () => {
    const ref = { current: null as Element | null }
    expect(resolveVisible(ref).pending).toBe(true)

    // Same ref object, filled on a later render: the key changes, so the hook
    // subscribes.
    const before = resolveVisible(ref).key
    ref.current = createElement()
    const after = resolveVisible(ref)
    expect(after.pending).toBe(false)
    expect(after.visible).toBe(ref.current)
    expect(after.key).not.toEqual(before)
  })

  test('options with a ref resolve the element and keep the tuning', () => {
    const ref = { current: null as Element | null }
    expect(resolveVisible({ element: ref, rootMargin: '100px' }).pending).toBe(
      true
    )

    ref.current = createElement()
    const resolved = resolveVisible({ element: ref, rootMargin: '100px' })
    expect(resolved.pending).toBe(false)
    expect(resolved.visible).toEqual({
      element: ref.current,
      rootMargin: '100px',
      threshold: undefined,
      page: undefined,
    })
  })

  test('inline options objects produce an equal key', () => {
    const element = createElement()
    const a = resolveVisible({ element, threshold: 0.5 })
    const b = resolveVisible({ element, threshold: 0.5 })
    expect(a.key).toEqual(b.key)
    expect(a.key.every((value, i) => Object.is(value, b.key[i]))).toBe(true)
  })

  test('options without an element only watch the page', () => {
    const resolved = resolveVisible({ page: true })
    expect(resolved.pending).toBe(false)
    expect(resolved.visible).toEqual({
      element: undefined,
      rootMargin: undefined,
      threshold: undefined,
      page: true,
    })
  })
})
