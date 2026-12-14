import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
import { lineDiff } from '../plans/diff'
import LineDiff from './line-diff.svelte'

describe('line-diff: one file of a keyword plan’s change', () => {
  it('shows the file, its counts, and the changed lines with their old and new numbers', async () => {
    const before = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n') + '\n'
    const after = before.replace('line 6\n', 'line six\n')
    render(LineDiff, { props: { path: 'src/lib/content/alternatives.js', ...lineDiff(before, after) } })
    await expect.element(page.getByText('src/lib/content/alternatives.js')).toBeInTheDocument()
    await expect.element(page.getByText('+1 −1')).toBeInTheDocument()
    const rows = page.getByRole('row')
    await expect.element(rows.nth(0)).toHaveTextContent('33 line 3')
    await expect.element(rows.nth(3)).toHaveTextContent('6-line 6')
    await expect.element(rows.nth(4)).toHaveTextContent('6+line six')
    expect(rows.elements()).toHaveLength(8)
  })
})
