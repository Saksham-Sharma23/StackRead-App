import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { STEP, heldX, moveSlot, slotUnder, slotsOf, type Slots } from '../ui/dragEdge.ts'
import { moveToTarget } from '../store/reorder.ts'

/*
 * Moving a card along its row. The others make room as it passes, and what is
 * on screen when it is let go is what the store saves: so nothing jumps.
 */

const SLOT = 144
const ROW = ['a', 'b', 'c', 'd', 'e']
const order = (slots: Slots) => Object.keys(slots).sort((p, q) => slots[p] - slots[q])

/** A drag, one frame at a time, as DraggableCard runs it. */
function drag(id: string, path: number[], row = ROW) {
  let slots = slotsOf(row)
  const home = slots[id] * SLOT
  const steps: number[] = []
  for (const by of path) {
    const to = slotUnder(home + by, SLOT, slots[id], row.length)
    if (to !== slots[id]) steps.push(to)
    slots = moveSlot(slots, id, to)
  }
  return { slots, steps }
}
const frames = (to: number, n = 40) => Array.from({ length: n }, (_, i) => (to * (i + 1)) / n)

test('the cards it passes step aside, one at a time', () => {
  const { slots, steps } = drag('b', frames(SLOT * 2))
  assert.deepEqual(steps, [2, 3])
  assert.deepEqual(order(slots), ['a', 'c', 'd', 'b', 'e'])
  assert.deepEqual(order(drag('d', frames(-SLOT * 3)).slots), ['d', 'a', 'b', 'c', 'e'])
})

test('taken there and back, the row is as it was', () => {
  const { slots } = drag('b', [...frames(SLOT * 3), ...frames(SLOT * 3).reverse(), 0])
  assert.deepEqual(slots, slotsOf(ROW))
})

test('a finger resting on the line between two places moves nothing back and forth', () => {
  const jitter = Array.from({ length: 30 }, (_, i) => SLOT / 2 + (i % 2 ? 6 : -6))
  assert.deepEqual(drag('b', jitter).steps, [])
  // Nor once it has crossed.
  assert.deepEqual(drag('b', [SLOT * (STEP + 0.05), ...jitter]).steps, [2])
})

test('a card never leaves its group, however far the finger goes', () => {
  assert.deepEqual(order(drag('b', [SLOT * 90]).slots), ['a', 'c', 'd', 'e', 'b'])
  assert.deepEqual(order(drag('b', [-SLOT * 90]).slots), ['b', 'a', 'c', 'd', 'e'])
  assert.equal(slotUnder(500, SLOT, 0, 1), 0, 'alone in its group')

  // It follows the finger inside the row, and is held back outside it.
  const last = SLOT * 4
  assert.equal(heldX(300, last), 300)
  assert.ok(heldX(-100, last) > -100 && heldX(-100, last) < 0)
  assert.ok(heldX(last + 100, last) > last && heldX(last + 100, last) < last + 100)
})

test('what is on screen when a card is let go is what the store saves', () => {
  for (const id of ROW) {
    for (let to = 0; to < ROW.length; to++) {
      const shown = order(moveSlot(slotsOf(ROW), id, to))
      // GroupRow names the target by the file that was in that place.
      const saved = moveToTarget(ROW, id, ROW[to]) ?? ROW
      assert.deepEqual(shown, saved, `${id} to ${to}`)
      // So when the saved order comes back every card is standing in it already.
      assert.deepEqual(slotsOf(saved), moveSlot(slotsOf(ROW), id, to))
    }
  }
})

test('a file the row does not know moves nothing', () => {
  const slots = slotsOf(ROW)
  assert.equal(moveSlot(slots, 'gone', 2), slots)
  assert.equal(moveSlot(slots, 'b', 1), slots)
})

test('a card is placed by its slot alone, never by the layout', () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
  const card = read('components/DraggableCard.tsx')
  assert.doesNotMatch(card, /layout=\{/, 'a layout animation would move it a second time, after the drop')
  assert.match(card, /seat: \{ width: SLOT, marginRight: -SLOT \}/)
  // The view that is raised must be the one its neighbours are siblings of.
  assert.match(card, /<Animated\.View style=\{\[styles\.seat, seat\]\}>/)
  assert.match(card.slice(card.indexOf('const seat = '), card.indexOf('const style = ')), /elevation: lifted/)
  const row = read('components/GroupRow.tsx')
  assert.match(row, /slots\.value = slotsOf\(visible\)\s*\n\s*\}, \[visible, slots\]\)/)
})

test('the held card is under the finger, and all of it is drawn', () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
  const card = read('components/DraggableCard.tsx')
  // It starts behind by the slop and closes that gap; it once kept it.
  assert.match(card, /slack\.value = gone\s*\n\s*slack\.value = withTiming\(0,/)
  assert.match(card, /homeX\.value \+ travel\.value - slack\.value/)
  assert.doesNotMatch(card, /e\.translationX/, 'which starts again at the first move after a hold')
  // The strip clips, so the lifted card needs room above it.
  const row = read('components/GroupRow.tsx')
  const room = (name: string) => Number(new RegExp(`const ${name} = (\\d+)`).exec(row)?.[1])
  const lift = Number(/lift: ([\d.]+)/.exec(read('ui/motion.ts'))?.[1])
  // Half of what a card and its title grow by.
  for (const name of ['HEADROOM', 'FOOTROOM']) assert.ok(room(name) >= ((lift - 1) * 235) / 2, name)
  assert.match(row, /scroller: \{ marginTop: -HEADROOM, marginBottom: -FOOTROOM \}/)
})
