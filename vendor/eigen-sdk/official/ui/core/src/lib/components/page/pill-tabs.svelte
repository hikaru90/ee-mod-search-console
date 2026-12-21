<script lang="ts">
  /* eslint-disable svelte/no-navigation-without-resolve -- tab hrefs go through appHref(), which calls resolve() */
  import { appHref } from '../../shell/href'

  /**
   * Pill sub-nav: a muted track with one white pill that slides (position +
   * width) to the current tab. Each label reserves its medium-weight width up
   * front, so the current tab's heavier font never shifts its neighbours.
   * Before the first measure (server render, hydration) the current tab
   * paints its own pill, so nothing flashes empty.
   */
  let {
    tabs,
    current,
    label,
    testId,
    tabTestId,
    class: className = '',
  }: {
    tabs: readonly { id: string; label: string; href: string }[]
    current?: string | null
    label: string
    testId?: string
    tabTestId: (id: string) => string
    class?: string
  } = $props()

  let pill = $state<{ x: number; w: number } | null>(null)
  let animate = $state(false)

  function measure(track: HTMLElement) {
    const place = () => {
      const active = track.querySelector<HTMLElement>('[aria-current="page"]')
      pill = active ? { x: active.offsetLeft, w: active.offsetWidth } : null
    }
    // Reads `current` so the attachment re-places the pill when the tab changes.
    void current
    place()
    const observer = new ResizeObserver(place)
    observer.observe(track)
    for (const child of track.children) observer.observe(child)
    // Slide only from the second placement on; the first lands in place.
    requestAnimationFrame(() => (animate = true))
    return () => observer.disconnect()
  }
</script>

<nav
  class="relative flex w-fit max-w-full gap-0.5 overflow-x-auto rounded-full bg-muted p-1 {className}"
  aria-label={label}
  data-testid={testId}
  {@attach measure}
>
  {#if pill}
    <span
      aria-hidden="true"
      class="pill-tabs-pill pointer-events-none absolute top-1 bottom-1 left-0 rounded-full {animate
        ? 'transition-[translate,width] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none'
        : ''}"
      style="translate: {pill.x}px 0; width: {pill.w}px"
    ></span>
  {/if}
  {#each tabs as tab (tab.id)}
    {@const on = current === tab.id}
    <a
      href={appHref(tab.href)}
      aria-current={on ? 'page' : undefined}
      data-testid={tabTestId(tab.id)}
      class="relative shrink-0 rounded-full px-3.5 py-1.5 text-sm whitespace-nowrap transition-colors duration-200 outline-none focus-visible:ring-2 focus-visible:ring-ring {on
        ? 'font-medium text-foreground'
        : 'text-muted-foreground hover:text-foreground'} {on && !pill ? 'pill-tabs-pill' : ''}"
    >
      <!-- The ::after twin (medium weight, zero height, invisible) fixes the width for both weights; text stays single. -->
      <span class="pill-tabs-label" data-label={tab.label}>{tab.label}</span>
    </a>
  {/each}
</nav>

<style>
  .pill-tabs-pill {
    background: var(--card);
    box-shadow:
      0 1px 3px rgb(0 0 0 / 0.12),
      0 0 0 0.5px rgb(0 0 0 / 0.06);
  }
  .pill-tabs-label {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
  }
  .pill-tabs-label::after {
    content: attr(data-label);
    height: 0;
    overflow: hidden;
    visibility: hidden;
    font-weight: 500;
    user-select: none;
    pointer-events: none;
  }
  :global(.dark) .pill-tabs-pill {
    /* Dark raises by a lighter step, not a shadow (layout.css, Ocean dark). */
    background: rgb(255 255 255 / 0.13);
    box-shadow: none;
  }
</style>
