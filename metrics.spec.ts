import { describe, expect, it } from 'vitest'
import { addRow, changesBetween, emptySums, finalize, sumRows } from './metrics'

describe('search console maths', () => {
  it('CTR is total clicks over total impressions, never an average of CTRs', () => {
    // Row A: 1/1 = 100 %, row B: 0/99 = 0 %. Average of CTRs would say 50 %; the truth is 1 %.
    const sums = sumRows([
      { clicks: 1, impressions: 1, position: 1 },
      { clicks: 0, impressions: 99, position: 10 },
    ])
    expect(finalize(sums).ctr).toBeCloseTo(0.01, 10)
  })

  it('combined position is weighted by impressions', () => {
    // 900 impressions at position 2 and 100 at position 12: (1800 + 1200) / 1000 = 3, not (2 + 12) / 2 = 7.
    const sums = sumRows([
      { clicks: 50, impressions: 900, position: 2 },
      { clicks: 1, impressions: 100, position: 12 },
    ])
    expect(sums).toEqual({ clicks: 51, impressions: 1000, positionWeight: 3000 })
    expect(finalize(sums)).toEqual({ clicks: 51, impressions: 1000, ctr: 0.051, position: 3 })
  })

  it('sums stay combinable: summing sums equals summing all rows', () => {
    const a = sumRows([{ clicks: 3, impressions: 30, position: 4 }])
    const b = sumRows([{ clicks: 1, impressions: 10, position: 8 }])
    const both = addRow(addRow(emptySums(), { clicks: 3, impressions: 30, position: 4 }), { clicks: 1, impressions: 10, position: 8 })
    expect({ clicks: a.clicks + b.clicks, impressions: a.impressions + b.impressions, positionWeight: a.positionWeight + b.positionWeight }).toEqual(both)
    expect(finalize(both).position).toBe(5)
  })

  it('no impressions: CTR and position are null, not 0 (nothing was shown)', () => {
    expect(finalize(emptySums())).toEqual({ clicks: 0, impressions: 0, ctr: null, position: null })
  })

  it('rejects negative or non-finite numbers from a row', () => {
    expect(() => addRow(emptySums(), { clicks: -1, impressions: 1, position: 1 })).toThrow(/clicks/)
    expect(() => addRow(emptySums(), { clicks: 0, impressions: Number.NaN, position: 1 })).toThrow(/impressions/)
  })

  describe('changes between two periods', () => {
    const before = [
      { key: 'shoes', clicks: 10, impressions: 100, positionWeight: 500 }, // pos 5
      { key: 'socks', clicks: 8, impressions: 80, positionWeight: 240 }, // pos 3
      { key: 'gone', clicks: 4, impressions: 40, positionWeight: 400 },
    ]
    const after = [
      { key: 'shoes', clicks: 30, impressions: 200, positionWeight: 400 }, // pos 2
      { key: 'socks', clicks: 2, impressions: 50, positionWeight: 300 }, // pos 6
      { key: 'new', clicks: 5, impressions: 20, positionWeight: 20 },
    ]

    it('splits into rose and fell by click change, largest first; position change is after − before (negative = better)', () => {
      const c = changesBetween(before, after, 10)
      expect(c.rose.map((r) => r.key)).toEqual(['shoes', 'new'])
      expect(c.fell.map((r) => r.key)).toEqual(['socks', 'gone'])
      expect(c.rose[0]).toEqual({
        key: 'shoes',
        before: { clicks: 10, impressions: 100, ctr: 0.1, position: 5 },
        after: { clicks: 30, impressions: 200, ctr: 0.15, position: 2 },
        clicksChange: 20,
        impressionsChange: 100,
        positionChange: -3,
      })
    })

    it('a key only in one period has a null position change and zeros on the missing side', () => {
      const c = changesBetween(before, after, 10)
      const added = c.rose.find((r) => r.key === 'new')!
      expect(added.before).toEqual({ clicks: 0, impressions: 0, ctr: null, position: null })
      expect(added.positionChange).toBeNull()
      const gone = c.fell.find((r) => r.key === 'gone')!
      expect(gone.clicksChange).toBe(-4)
    })

    it('ties on clicks order by impression change; unchanged clicks go nowhere; limit applies per side', () => {
      const c = changesBetween(
        [
          { key: 'a', clicks: 1, impressions: 10, positionWeight: 10 },
          { key: 'b', clicks: 1, impressions: 10, positionWeight: 10 },
          { key: 'same', clicks: 3, impressions: 10, positionWeight: 10 },
        ],
        [
          { key: 'a', clicks: 2, impressions: 11, positionWeight: 11 },
          { key: 'b', clicks: 2, impressions: 50, positionWeight: 50 },
          { key: 'same', clicks: 3, impressions: 90, positionWeight: 90 },
        ],
        1,
      )
      expect(c.rose.map((r) => r.key)).toEqual(['b'])
      expect(c.fell).toEqual([])
    })
  })
})
