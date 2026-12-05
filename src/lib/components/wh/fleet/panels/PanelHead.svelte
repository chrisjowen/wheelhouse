<script lang="ts">
	import type { Snippet } from 'svelte';

	/** A Fleet panel page's heading: where it is, its title (the last words in gold), a line under it. */
	let {
		kicker,
		title,
		gold,
		sub,
		testid = 'panel-title',
		aside
	}: {
		kicker: string;
		title: string;
		gold?: string;
		sub?: string | null;
		testid?: string;
		aside?: Snippet;
	} = $props();
</script>

<div class="flex flex-wrap items-end justify-between gap-3">
	<div class="min-w-0">
		<p class="mono-label">{kicker}</p>
		<h1 class="mt-2 text-[2.1rem] leading-tight text-balance" data-testid={testid}>
			{gold ? `${title} ` : title}{#if gold}<em class="text-gold">{gold}</em>{/if}
		</h1>
		{#if sub}<p class="mt-1 max-w-prose text-sm text-muted-foreground">{sub}</p>{/if}
	</div>
	{#if aside}<div class="flex flex-wrap items-center gap-2">{@render aside()}</div>{/if}
</div>
