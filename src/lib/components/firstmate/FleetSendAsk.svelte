<script lang="ts">
	/**
	 * "Send this to the fleet?": one of the captain's Fleet alerts set to Ask me first (or
	 * an event kind's default, which asks until they choose) wants to send what their ship
	 * just did. **Send** sends it, **Not this time** drops it, **Always** sends it and from
	 * now on sends the like at once, **Never** drops it and switches that alert off
	 * (cloud/notify-rules.ts).
	 */
	import { Megaphone } from '@lucide/svelte';
	import { answerAsk } from '$lib/client/notifications.svelte';
	import { eventName, KIND_WORDS, toWords, type PendingSend } from '$lib/notifications';

	let { ask, token = '' }: { ask: PendingSend; token?: string } = $props();

	let busy = $state(false);
	let error = $state<string | null>(null);
	async function choose(choice: 'send' | 'skip' | 'always' | 'never') {
		if (busy) return;
		busy = true;
		error = null;
		const r = await answerAsk(ask.id, choice, token);
		busy = false;
		if (!r.ok) error = r.error;
	}
	const btn =
		'flex min-h-9 cursor-pointer items-center rounded-md px-3 text-xs font-medium disabled:opacity-60 max-md:min-h-11';
</script>

<article
	class="flex flex-col items-start"
	aria-label="Send this to the fleet?"
	data-fleet-ask={ask.id}
>
	<div
		class="w-full max-w-[40rem] rounded-lg border border-l-[3px] border-l-brass bg-card px-4 py-3"
	>
		<header class="flex flex-wrap items-center gap-x-2 gap-y-1">
			<Megaphone class="size-4 text-brass" aria-hidden="true" />
			<span class="text-sm font-semibold">Send this to {toWords(ask.draft.to)}?</span>
			<span class="text-xs text-muted-foreground"
				>{eventName(ask.on)}{ask.project ? ` on ${ask.project}` : ''} · {ask.rule
					? `your alert “${ask.rule.name}”`
					: 'your default for it'} asks first</span
			>
		</header>
		<div class="mt-2 rounded-md border bg-background/60 px-3 py-2">
			<p class="text-xs font-medium text-muted-foreground">
				As {KIND_WORDS[ask.draft.kind].name.toLowerCase()}
			</p>
			<p class="mt-0.5 text-sm font-medium">{ask.draft.title}</p>
			{#if ask.draft.body}<p class="text-sm text-foreground/80">{ask.draft.body}</p>{/if}
		</div>
		<div class="mt-2.5 flex flex-wrap gap-2">
			<button
				type="button"
				class="{btn} bg-foreground text-background hover:opacity-90"
				disabled={busy}
				data-ask-send
				onclick={() => choose('send')}>Send</button
			>
			<button
				type="button"
				class="{btn} border hover:bg-muted"
				disabled={busy}
				onclick={() => choose('skip')}>Not this time</button
			>
			<button
				type="button"
				class="{btn} border hover:bg-muted"
				disabled={busy}
				title="Send it, and send the like at once from now on"
				onclick={() => choose('always')}>Always</button
			>
			<button
				type="button"
				class="{btn} border hover:bg-muted"
				disabled={busy}
				title="Don’t send it, and switch this alert off"
				onclick={() => choose('never')}>Never</button
			>
		</div>
		{#if error}<p class="mt-1.5 text-xs text-danger" role="alert">{error}</p>{/if}
	</div>
</article>
