import { describe, expect, test } from 'bun:test'
import { createElement } from '../../core/test/fake-dom'
import { resolveVisibility } from '../src/resolve-visibility'

// The hook resubscribes when `pending` or any `key` value changes, so these
// cover its gating decisions without rendering React.
describe('resolveVisibility', () => {
  test('booleans and nothing pass through', () => {
    expect(resolveVisibility(true)).toEqual({
      pending: false,
      visibility: true,
      key: [true],
    })
    expect(resolveVisibility(undefined).visibility).toBeUndefined()
    expect(resolveVisibility(undefined).pending).toBe(false)
  })

  test('an element passes through', () => {
    const element = createElement()
    const resolved = resolveVisibility(element)
    expect(resolved.pending).toBe(false)
    expect(resolved.visibility).toBe(element)
  })

  test('an empty ref is pending, not ungated', () => {
    const ref = { current: null as Element | null }
    expect(resolveVisibility(ref).pending).toBe(true)

    // Same ref object, filled on a later render: the key changes, so the hook
    // subscribes.
    const before = resolveVisibility(ref).key
    ref.current = createElement()
    const after = resolveVisibility(ref)
    expect(after.pending).toBe(false)
    expect(after.visibility).toBe(ref.current)
    expect(after.key).not.toEqual(before)
  })

  test('options with a ref resolve the element and keep the tuning', () => {
    const ref = { current: null as Element | null }
    expect(
      resolveVisibility({ element: ref, rootMargin: '100px' }).pending
    ).toBe(true)

    ref.current = createElement()
    const resolved = resolveVisibility({ element: ref, rootMargin: '100px' })
    expect(resolved.pending).toBe(false)
    expect(resolved.visibility).toEqual({
      element: ref.current,
      rootMargin: '100px',
      threshold: undefined,
      page: undefined,
    })
  })

  test('inline options objects produce an equal key', () => {
    const element = createElement()
    const a = resolveVisibility({ element, threshold: 0.5 })
    const b = resolveVisibility({ element, threshold: 0.5 })
    expect(a.key).toEqual(b.key)
    expect(a.key.every((value, i) => Object.is(value, b.key[i]))).toBe(true)
  })

  test('options without an element only watch the page', () => {
    const resolved = resolveVisibility({ page: true })
    expect(resolved.pending).toBe(false)
    expect(resolved.visibility).toEqual({
      element: undefined,
      rootMargin: undefined,
      threshold: undefined,
      page: true,
    })
  })
})
