<script lang="ts">
	import type { Snippet } from 'svelte';
	import { mateHref, mateStatus, mateWhere, ageText } from '$lib/fleetpanels';
	import type { SecondMate } from '$lib/types';
	import MateMark from './MateMark.svelte';
	import PanelCounts from './PanelCounts.svelte';
	import PanelPill from './PanelPill.svelte';

	/** A second mate as a card: its state, its work at a glance, and its last word. */
	let { mate, actions }: { mate: SecondMate; actions?: Snippet } = $props();
	const status = $derived(mateStatus(mate));
	const last = $derived(mate.lastReport);
</script>

<article
	class="flex flex-col rounded-lg border bg-card {status.tone === 'need' ? 'border-gold/55' : ''}"
	data-testid="panel-mate"
	data-mate={mate.id}
>
	<a class="flex items-center gap-3 px-4 pt-4 pb-3 hover:bg-muted/30" href={mateHref(mate.id)}>
		<span class="flex min-w-0 flex-1 items-center gap-3">
			<MateMark id={mate.id} />
		</span>
		<PanelPill tone={status.tone} text={status.text} />
	</a>
	<p class="-mt-2 px-4 pb-3 pl-17 text-xs text-muted-foreground">{mateWhere(mate)}</p>
	<div class="border-t border-hair">
		<PanelCounts
			testid="panel-mate-counts"
			items={[
				{ n: mate.inFlight.length, label: 'In progress' },
				{ n: mate.queued.length, label: 'Queued' },
				{ n: mate.captainDecisions, label: 'Needs you', need: true }
			]}
		/>
	</div>
	<div
		class="mt-auto flex flex-wrap items-center gap-2 border-t border-hair px-4 py-2.5 text-xs text-muted-foreground"
	>
		{#each mate.projects.slice(0, 2) as p (p)}
			<span class="rounded-full border border-hair px-2 py-0.5 font-mono">{p}</span>
		{/each}
		<span class="ml-auto min-w-0 truncate">
			{#if last}{last.text}{ageText(last.ageSeconds)
					? ` · ${ageText(last.ageSeconds)}`
					: ''}{:else}{mate.stateLabel}{/if}
		</span>
		{#if actions}{@render actions()}{/if}
	</div>
</article>
