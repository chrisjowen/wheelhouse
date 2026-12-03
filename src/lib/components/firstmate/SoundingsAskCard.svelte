<script lang="ts">
	/**
	 * An ask to Firstmate the captain sent from Soundings elsewhere (a finding
	 * on the Health page, or the ship's bell), in the chat at the time it was
	 * sent, following it until Firstmate replies (lib/chat/soundings.ts).
	 */
	import { ArrowRight, HeartPulse } from '@lucide/svelte';
	import { askStatus, type SoundingsAsk } from '$lib/chat/soundings';
	import { FINDINGS_PAGE } from '$lib/soundings';
	import AskLine from './AskLine.svelte';

	let { ask, now }: { ask: SoundingsAsk; now: number } = $props();

	const time = (at: string) =>
		new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
	const status = $derived(askStatus(ask.message, now));
</script>

<article
	class="flex flex-col items-start"
	aria-label="Asked Firstmate from Soundings, {time(ask.at)}"
	data-soundings-ask-card
>
	<div
		class="w-full max-w-[34rem] rounded-lg border border-l-[3px] border-l-warning bg-card px-4 py-3 text-left"
	>
		<header class="flex flex-wrap items-center gap-x-2 gap-y-1">
			<span
				class="flex items-center gap-1 rounded bg-warning/10 px-1.5 text-xs leading-[1.15rem] font-medium text-warning"
				><HeartPulse class="size-3" aria-hidden="true" />Soundings · you asked Firstmate</span
			>
			<time class="text-xs text-muted-foreground" datetime={ask.at}>{time(ask.at)}</time>
		</header>
		<p class="mt-1.5 line-clamp-3 text-sm leading-snug">{ask.message.text}</p>
		<div class="mt-2.5 border-t pt-2.5"><AskLine {status} /></div>
		<p class="mt-2.5 text-xs">
			<a href={FINDINGS_PAGE} class="inline-flex items-center gap-1 text-sea hover:underline"
				>Open Health<ArrowRight class="size-3.5" aria-hidden="true" /></a
			>
		</p>
	</div>
</article>
