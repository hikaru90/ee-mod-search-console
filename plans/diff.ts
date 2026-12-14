/**
 * A line diff of a file before and after a change (the plan page shows it; structure, no model):
 * Myers' O(ND) shortest edit script over the lines between the common head and tail, then the
 * changed lines grouped into hunks with a few unchanged lines around each, as `diff -U3` does.
 */

export type DiffLine = { op: ' ' | '-' | '+'; text: string }
export type Hunk = {
  /** 1-based first line of the hunk in the old / new file (0 when the hunk has no line there). */
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: DiffLine[]
}
export type FileDiff = { added: number; removed: number; hunks: Hunk[] }

const splitLines = (s: string): string[] => (s === '' ? [] : s.replace(/\n$/, '').split('\n'))

/** The edit script between a and b, line by line (Myers 1986, with the trace kept for the walk back). */
function editScript(a: readonly string[], b: readonly string[]): DiffLine[] {
  const n = a.length
  const m = b.length
  const max = n + m
  const offset = max
  let v: Int32Array<ArrayBufferLike> = new Int32Array(2 * max + 2)
  const trace: Int32Array<ArrayBufferLike>[] = []
  let found = -1
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice())
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? v[offset + k + 1]! : v[offset + k - 1]! + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x++
        y++
      }
      v[offset + k] = x
      if (x >= n && y >= m) {
        found = d
        break
      }
    }
    if (found >= 0) break
  }
  // Walk back through the trace: each step one deletion or insertion, with the diagonal before it.
  const out: DiffLine[] = []
  let x = n
  let y = m
  for (let d = found; d > 0; d--) {
    v = trace[d]!
    const k = x - y
    const prevK = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? k + 1 : k - 1
    const prevX = v[offset + prevK]!
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) {
      out.push({ op: ' ', text: a[--x]! })
      y--
    }
    if (x === prevX) out.push({ op: '+', text: b[--y]! })
    else out.push({ op: '-', text: a[--x]! })
  }
  while (x > 0 && y > 0) {
    out.push({ op: ' ', text: a[--x]! })
    y--
  }
  return out.reverse()
}

export function lineDiff(before: string, after: string, context = 3): FileDiff {
  const a = splitLines(before)
  const b = splitLines(after)
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const script: DiffLine[] = [
    ...a.slice(0, head).map((text) => ({ op: ' ' as const, text })),
    ...editScript(a.slice(head, a.length - tail), b.slice(head, b.length - tail)),
    ...a.slice(a.length - tail).map((text) => ({ op: ' ' as const, text })),
  ]

  // Positions in both files of every script line, then hunks: changed lines with `context` around them.
  const at: Array<{ oldLine: number; newLine: number }> = []
  let o = 0
  let nw = 0
  for (const l of script) {
    at.push({ oldLine: o, newLine: nw })
    if (l.op !== '+') o++
    if (l.op !== '-') nw++
  }
  const changed = script.map((l, i) => (l.op === ' ' ? -1 : i)).filter((i) => i >= 0)
  const hunks: Hunk[] = []
  let i = 0
  while (i < changed.length) {
    const start = Math.max(0, changed[i]! - context)
    let end = changed[i]!
    // Changes closer than 2 × context share one hunk.
    while (i + 1 < changed.length && changed[i + 1]! - end <= 2 * context + 1) end = changed[++i]!
    i++
    const stop = Math.min(script.length - 1, end + context)
    const lines = script.slice(start, stop + 1)
    const oldLines = lines.filter((l) => l.op !== '+').length
    const newLines = lines.filter((l) => l.op !== '-').length
    hunks.push({
      oldStart: oldLines === 0 ? at[start]!.oldLine : at[start]!.oldLine + 1,
      oldLines,
      newStart: newLines === 0 ? at[start]!.newLine : at[start]!.newLine + 1,
      newLines,
      lines,
    })
  }
  return { added: script.filter((l) => l.op === '+').length, removed: script.filter((l) => l.op === '-').length, hunks }
}
