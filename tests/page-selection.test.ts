import test from 'node:test'
import assert from 'node:assert/strict'
import { allPageSelected, mergePageSelection } from '../src/components/page-selection'

test('全选状态只依据当前页，翻页选择会合并且去重', () => {
  const firstPage = Array.from({ length: 10 }, (_, index) => index)
  const secondPage = Array.from({ length: 10 }, (_, index) => index + 10)
  assert.equal(allPageSelected(firstPage, secondPage), false)
  const merged = mergePageSelection(firstPage, secondPage, true)
  assert.equal(merged.length, 20)
  assert.equal(allPageSelected(merged, secondPage), true)
  assert.deepEqual(mergePageSelection(merged, secondPage, false), firstPage)
})

test('取消当前页不会清除其他页的选中项', () => {
  const selected = [0, 1, 10, 11]
  assert.deepEqual(mergePageSelection(selected, [10, 11], false), [0, 1])
  assert.equal(allPageSelected([], []), false)
})
