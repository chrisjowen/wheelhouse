<script lang="ts">
	import { ago } from '$lib/format';
	import { USAGE_WINDOW_DAYS, type KnowledgeUsage } from '$lib/knowledge';

	/**
	 * Whether Firstmate and its crews use the team's knowledge: the last week's searches,
	 * how many found something, and the facts they filed, as this ship's bridges counted
	 * them. In amber when crews searched and found nothing.
	 */
	let { usage, now }: { usage: KnowledgeUsage; now: number } = $props();

	const empty = $derived(usage.searches > 0 && usage.answered === 0);
	const items = $derived([
		{ n: usage.searches, label: usage.searches === 1 ? 'Search' : 'Searches', need: false },
		{ n: usage.answered, label: 'Answered', need: empty },
		{ n: usage.filed, label: usage.filed === 1 ? 'Fact filed' : 'Facts filed', need: false }
	]);
	const line = $derived(
		usage.searches + usage.reads + usage.filed === 0
			? `No crew has used it in the last ${USAGE_WINDOW_DAYS} days.`
			: empty
				? `${usage.searches === 1 ? 'One search' : `${usage.searches} searches`} found nothing: there is little filed yet.`
				: `${Math.round((usage.answered / Math.max(usage.searches, 1)) * 100)}% of searches found something.`
	);
</script>

<div class="rounded-lg border bg-card" data-testid="knowledge-usage">
	<dl class="grid grid-cols-3 divide-x divide-hair">
		{#each items as item (item.label)}
			<div
				class="flex flex-col-reverse items-center px-2 py-4 text-center"
				data-need={item.need || undefined}
			>
				<dt class="mt-1.5 text-xs {item.need ? 'text-gold' : 'text-muted-foreground'}">
					{item.label}
				</dt>
				<dd class="font-title text-3xl leading-none tabular-nums {item.need ? 'text-gold' : ''}">
					{item.n}
				</dd>
			</div>
		{/each}
	</dl>
	<p class="border-t border-hair px-4 py-3 text-xs text-muted-foreground">
		{line}
		{#if usage.lastAt}<span class="block pt-0.5">Last used {ago(usage.lastAt, now)}.</span>{/if}
	</p>
</div>
