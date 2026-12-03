<script lang="ts">
	/**
	 * A Soundings report that wants a look, in the Firstmate chat: its
	 * headline, the likely cause and the suggested fix, with a link to the
	 * Health page's findings. Wheelhouse's own card for the captain to read;
	 * nothing of it goes to Firstmate (lib/soundings.ts, soundingsCard).
	 */
	import { ArrowRight, HeartPulse } from '@lucide/svelte';
	import { FINDINGS_PAGE, type SoundingsCard } from '$lib/soundings';

	let { card }: { card: SoundingsCard } = $props();

	const time = (at: string) =>
		new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
</script>

<article
	class="flex flex-col items-start"
	aria-label="Soundings report, {time(card.at)}"
	data-soundings-card
>
	<div
		class="w-full max-w-[34rem] rounded-lg border border-l-[3px] border-l-warning bg-card px-4 py-3 text-left"
	>
		<header class="flex flex-wrap items-center gap-x-2 gap-y-1">
			<span
				class="flex items-center gap-1 rounded bg-warning/10 px-1.5 text-xs leading-[1.15rem] font-medium text-warning"
				><HeartPulse class="size-3" aria-hidden="true" />Soundings · wants a look</span
			>
			<time class="text-xs text-muted-foreground" datetime={card.at}>{time(card.at)}</time>
		</header>
		<p class="mt-1.5 text-sm font-medium">{card.headline}</p>
		{#if card.cause || card.fix}
			<dl class="mt-2 space-y-1.5 text-sm leading-snug">
				{#if card.cause}
					<div>
						<dt class="mono-label">Likely cause</dt>
						<dd class="mt-0.5">{card.cause}</dd>
					</div>
				{/if}
				{#if card.fix}
					<div>
						<dt class="mono-label">Suggested fix</dt>
						<dd class="mt-0.5">{card.fix}</dd>
					</div>
				{/if}
			</dl>
		{/if}
		<p class="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
			<a href={FINDINGS_PAGE} class="flex items-center gap-1 text-sea hover:underline"
				>Open Health<ArrowRight class="size-3.5" aria-hidden="true" /></a
			>
			{#if card.more}<span>{card.more} more {card.more === 1 ? 'item' : 'items'} in the report</span
				>{/if}
		</p>
	</div>
</article>
