<script lang="ts">
	/**
	 * A Soundings report that wants a look, in the Firstmate chat: its
	 * headline, the likely cause and the suggested fix, with a link to the
	 * Health page's findings. The card is Wheelhouse's own, for the captain to
	 * read; **Ask Firstmate to look into it** sends Firstmate a note about it,
	 * and the card then follows that note until Firstmate replies, saying so
	 * plainly when no answer has come (lib/chat/soundings.ts).
	 */
	import { ArrowRight, HeartPulse, Send } from '@lucide/svelte';
	import { sendToInbox } from '$lib/client/chat.svelte';
	import { askId, askNote, askStatus } from '$lib/chat/soundings';
	import { FINDINGS_PAGE, type SoundingsCard } from '$lib/soundings';
	import type { BridgeMessage } from '$lib/types';
	import AskLine from './AskLine.svelte';

	let {
		card,
		message = null,
		token = '',
		now
	}: {
		card: SoundingsCard;
		/** The ask about it, from Wheelhouse's record of what it sent; null before one. */
		message?: BridgeMessage | null;
		token?: string;
		now: number;
	} = $props();

	let sending = $state(false);
	let error = $state<string | null>(null);

	async function ask() {
		if (sending) return;
		sending = true;
		error = null;
		const r = await sendToInbox(askNote(card), token, null, askId(card));
		sending = false;
		if (!r.ok) error = r.error;
	}

	const time = (at: string) =>
		new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
	const status = $derived(message ? askStatus(message, now) : null);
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
		<div class="mt-2.5 border-t pt-2.5" data-soundings-ask>
			{#if status && status.state !== 'failed'}
				<AskLine {status} />
			{:else}
				<button
					type="button"
					class="flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium hover:bg-muted disabled:cursor-default disabled:opacity-60"
					disabled={sending}
					onclick={ask}
					><Send class="size-3.5" aria-hidden="true" />{status || error
						? 'Try again'
						: 'Ask Firstmate to look into it'}</button
				>
				{#if status}<div class="mt-1.5"><AskLine {status} /></div>{/if}
				{#if error}<p class="mt-1.5 text-xs text-danger" role="alert">{error}</p>{/if}
			{/if}
		</div>
		<p class="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
			<a href={FINDINGS_PAGE} class="flex items-center gap-1 text-sea hover:underline"
				>Open Health<ArrowRight class="size-3.5" aria-hidden="true" /></a
			>
			{#if card.more}<span>{card.more} more {card.more === 1 ? 'item' : 'items'} in the report</span
				>{/if}
			<span class="ml-auto" data-soundings-no-reply
				>From Wheelhouse’s health check: no one to reply to</span
			>
		</p>
	</div>
</article>
