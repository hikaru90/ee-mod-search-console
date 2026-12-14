import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
import { lineDiff } from '../../../../../plans/diff'
import { gwPlan } from '../../../../../plans/site-fixture'
import { verdictOf, verdictText } from '../../../../../plans/verdict'
import type { PlanGet } from '../../../../../plans/tools'
import Page from './+page.svelte'

const NOW = '2026-12-14T10:00:00.000Z'

function plan(over: Partial<PlanGet> = {}): PlanGet {
  const p = gwPlan()
  const v = verdictOf(p)
  return {
    engine: 'google',
    siteUrl: 'sc-domain:k.de',
    id: '11111111-1111-4111-8111-111111111111',
    keyword: p.keyword,
    status: 'ready',
    requestedBy: 'u-ada',
    createdAt: NOW,
    updatedAt: NOW,
    startedAt: NOW,
    finishedAt: NOW,
    error: null,
    verdict: { ...v, text: { en: verdictText(v, 'en'), de: verdictText(v, 'de') } },
    hasChange: true,
    changeGap: null,
    applied: null,
    undo: null,
    recheckAt: null,
    recheck: null,
    plan: p,
    change: {
      app: 'site',
      repo: 'k/site',
      branch: 'main',
      rev: 'a'.repeat(40),
      summary: 'Adds a section for companies.',
      notDone: ['The link from /alternativen: its content is not in these files.'],
      files: [{ path: 'src/lib/content/alternatives.js', ...lineDiff('a\nb\n', 'a\nc\n') }],
    },
    ...over,
  }
}

const deploy = (state: 'queued' | 'running' | 'live' | 'failed', error: string | null = null) => ({ state, queuedAt: NOW, startedAt: NOW, endedAt: state === 'live' || state === 'failed' ? NOW : null, commit: null, error, code: null })
const commit = (state: 'queued' | 'running' | 'live' | 'failed', error: string | null = null) => ({
  app: 'site',
  repo: 'k/site',
  branch: 'main',
  parent: 'a'.repeat(40),
  commit: 'b'.repeat(40),
  url: `https://github.com/k/site/commit/${'b'.repeat(40)}`,
  by: 'u-ada',
  at: NOW,
  deploy: deploy(state, error),
})

describe('the keyword plan page', () => {
  it('a ready plan: the verdict, the honest outlook, the change as a diff with what it does not do, and Apply', async () => {
    render(Page, { props: { data: { plan: plan() }, form: null, params: { id: '11111111-1111-4111-8111-111111111111' } } })
    await expect.element(page.getByTestId('seo-plan-verdict')).toHaveTextContent('Google shows /alternativen at position 88, but /alternativen/google-workspace is the page that answers it')
    await expect.element(page.getByText(/changes on the page alone rarely bring it into the top 10/)).toBeInTheDocument()
    await expect.element(page.getByText('Adds a section for companies.')).toBeInTheDocument()
    await expect.element(page.getByText('The link from /alternativen: its content is not in these files.')).toBeInTheDocument()
    await expect.element(page.getByTestId('seo-plan-diff')).toHaveTextContent('+c')
    await expect.element(page.getByTestId('seo-plan-apply')).toBeInTheDocument()
    expect(page.getByTestId('seo-plan-undo').elements()).toHaveLength(0)
    await expect.element(page.getByTestId('seo-plan-numbers')).toHaveTextContent('/alternativen')
  })

  it('applied: the commit, the deploy until it is live, then Undo', async () => {
    const { rerender } = render(Page, { props: { data: { plan: plan({ status: 'applied', applied: commit('running') }) }, form: null, params: { id: '11111111-1111-4111-8111-111111111111' } } })
    await expect.element(page.getByTestId('seo-plan-deploy')).toHaveTextContent('Deploying the site')
    expect(page.getByTestId('seo-plan-apply').elements()).toHaveLength(0)
    expect(page.getByTestId('seo-plan-undo').elements()).toHaveLength(0)
    await rerender({ data: { plan: plan({ status: 'applied', applied: commit('live'), recheckAt: '2027-02-08T10:00:00.000Z' }) }, form: null, params: { id: '11111111-1111-4111-8111-111111111111' } })
    await expect.element(page.getByTestId('seo-plan-deploy')).toHaveTextContent('Live since')
    await expect.element(page.getByTestId('seo-plan-undo')).toBeInTheDocument()
    await expect.element(page.getByText(/compares the numbers on/)).toBeInTheDocument()
    await expect.element(page.getByRole('link', { name: /Committed bbbbbbb/ })).toHaveAttribute('href', `https://github.com/k/site/commit/${'b'.repeat(40)}`)
  })

  it('a failed deploy says why and offers Deploy again; a plan without a change says why', async () => {
    const { rerender } = render(Page, { props: { data: { plan: plan({ status: 'applied', applied: commit('failed', 'build failed: npm run build exited 1') }) }, form: null, params: { id: '11111111-1111-4111-8111-111111111111' } } })
    await expect.element(page.getByTestId('seo-plan-deploy')).toHaveTextContent('The deploy failed: build failed: npm run build exited 1')
    await expect.element(page.getByTestId('seo-plan-deploy-again')).toBeInTheDocument()
    await rerender({
      data: { plan: plan({ change: null, hasChange: false, changeGap: { reason: 'no_app', hosts: ['k.de'], apps: [], text: { en: 'No app in Website → Apps serves k.de.', de: 'Keine App.' } } }) },
      form: null,
      params: { id: '11111111-1111-4111-8111-111111111111' },
    })
    await expect.element(page.getByTestId('seo-plan-gap')).toHaveTextContent('No app in Website → Apps serves k.de.')
    expect(page.getByTestId('seo-plan-apply').elements()).toHaveLength(0)
  })

  it('while the module works on it: the status, no verdict yet; a failed plan shows the reason', async () => {
    const { rerender } = render(Page, { props: { data: { plan: plan({ status: 'reading_site', verdict: null, plan: null, change: null, hasChange: false }) }, form: null, params: { id: '11111111-1111-4111-8111-111111111111' } } })
    await expect.element(page.getByTestId('seo-plan-status')).toHaveTextContent('Reading the site')
    await expect.element(page.getByText(/This page updates by itself/)).toBeInTheDocument()
    await rerender({ data: { plan: plan({ status: 'failed', error: 'Reading the site failed: HTTP 500', verdict: null, plan: null, change: null, hasChange: false }) }, form: null, params: { id: '11111111-1111-4111-8111-111111111111' } })
    await expect.element(page.getByTestId('seo-plan-error')).toHaveTextContent('Reading the site failed: HTTP 500')
  })
})

