import { describe, expect, it } from 'vitest'
import { lineDiff } from './diff'

const lines = (n: number, f = (i: number) => `line ${i}`) => Array.from({ length: n }, (_, i) => f(i + 1)).join('\n') + '\n'

describe('lineDiff', () => {
  it('an unchanged file has no hunks', () => {
    expect(lineDiff('a\nb\n', 'a\nb\n')).toEqual({ added: 0, removed: 0, hunks: [] })
  })

  it('one changed line: a hunk with three lines of context each side, numbered like diff -U3', () => {
    const before = lines(20)
    const after = before.replace('line 10\n', 'line ten\n')
    const d = lineDiff(before, after)
    expect(d.added).toBe(1)
    expect(d.removed).toBe(1)
    expect(d.hunks).toHaveLength(1)
    const h = d.hunks[0]!
    expect([h.oldStart, h.oldLines, h.newStart, h.newLines]).toEqual([7, 7, 7, 7])
    expect(h.lines.map((l) => `${l.op}${l.text}`)).toEqual([' line 7', ' line 8', ' line 9', '-line 10', '+line ten', ' line 11', ' line 12', ' line 13'])
  })

  it('distant changes are separate hunks; near ones share one', () => {
    const before = lines(60)
    const far = before.replace('line 5\n', 'five\n').replace('line 50\n', 'fifty\n')
    expect(lineDiff(before, far).hunks).toHaveLength(2)
    const near = before.replace('line 5\n', 'five\n').replace('line 11\n', 'eleven\n')
    expect(lineDiff(before, near).hunks).toHaveLength(1)
  })

  it('inserted lines (a new entry) and a file grown at its end', () => {
    const before = 'export const x = [\n  { a: 1 },\n]\n'
    const after = 'export const x = [\n  { a: 1 },\n  { a: 2 },\n  { a: 3 },\n]\n'
    const d = lineDiff(before, after)
    expect(d).toMatchObject({ added: 2, removed: 0 })
    expect(d.hunks[0]!.lines.filter((l) => l.op === '+').map((l) => l.text)).toEqual(['  { a: 2 },', '  { a: 3 },'])
    expect(lineDiff('a\n', 'a\nb\n').hunks[0]).toMatchObject({ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2 })
    expect(lineDiff('', 'a\n').hunks[0]).toMatchObject({ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1 })
  })

  it('reversing a change gives the mirrored diff (Undo)', () => {
    const before = lines(30)
    const after = before.replace('line 3\n', 'three\nand more\n').replace('line 25\n', '')
    const forward = lineDiff(before, after)
    const back = lineDiff(after, before)
    expect([back.added, back.removed]).toEqual([forward.removed, forward.added])
  })
})
