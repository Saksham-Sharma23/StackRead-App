import { test } from 'node:test'
import assert from 'node:assert/strict'

import { moveToTarget } from '../store/reorder.ts'

/*
 * AUDIT5 A5 — reordering by id.
 *
 * The row draws the *visible* files; the store holds every file, including
 * those in their undo window. A move must touch the file that was dragged,
 * whatever is hidden around it.
 */

/** What a splice on the visible list produces, the behaviour a drag shows. */
function visibleMove(visible: string[], from: number, to: number): string[] {
  const out = [...visible]
  const [moved] = out.splice(from, 1)
  out.splice(to, 0, moved)
  return out
}

test('the audit scenario: a hidden file to the left no longer shifts the move', () => {
  // Row [A, B, C, D]; B removed (undo showing); D dragged to the front.
  const stored = ['A', 'B', 'C', 'D']
  const visible = ['A', 'C', 'D']
  const from = visible.indexOf('D')
  const to = 0

  const next = moveToTarget(stored, visible[from], visible[to])!
  assert.deepEqual(next.filter((id) => id !== 'B'), visibleMove(visible, from, to))
  assert.deepEqual(next, ['D', 'A', 'B', 'C'], 'D moved, and B kept its place relative to A and C')
})

test('agrees with a visible splice in every direction, with hidden files anywhere', () => {
  const stored = ['h1', 'A', 'B', 'h2', 'C', 'D', 'h3', 'E']
  const hidden = new Set(['h1', 'h2', 'h3'])
  const visible = stored.filter((id) => !hidden.has(id))

  for (let from = 0; from < visible.length; from++) {
    for (let to = 0; to < visible.length; to++) {
      const next = moveToTarget(stored, visible[from], visible[to])
      if (from === to) {
        assert.equal(next, null)
        continue
      }
      assert.ok(next, `${from}→${to}`)
      assert.deepEqual(next.filter((id) => !hidden.has(id)), visibleMove(visible, from, to), `${from}→${to}`)
      assert.equal(next.length, stored.length, 'nothing lost or duplicated')
    }
  }
})

test('with nothing hidden it is exactly the old index-based move', () => {
  const order = ['a', 'b', 'c', 'd', 'e']
  for (let from = 0; from < order.length; from++) {
    for (let to = 0; to < order.length; to++) {
      if (from === to) continue
      assert.deepEqual(moveToTarget(order, order[from], order[to]), visibleMove(order, from, to))
    }
  }
})

test('an id that is not in the group changes nothing', () => {
  assert.equal(moveToTarget(['a', 'b'], 'x', 'a'), null)
  assert.equal(moveToTarget(['a', 'b'], 'a', 'x'), null)
})
