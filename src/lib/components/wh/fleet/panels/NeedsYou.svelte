<script lang="ts">
	import { Scale } from '@lucide/svelte';
	import { mateName } from '$lib/client/matenames.svelte';
	import { cardHref, type InboxCard } from '$lib/inbox';

	/** The one question waiting on the captain, in amber, with the way to answer it. */
	let { card, from = true }: { card: InboxCard; from?: boolean } = $props();
</script>

<section
	class="flex flex-col gap-3 rounded-lg border border-gold/60 bg-gold/8 px-4 py-4 sm:flex-row sm:items-center sm:gap-4 sm:px-5"
	aria-label="Needs you"
	data-testid="panel-needs-you"
>
	<div class="flex min-w-0 flex-1 items-center gap-4">
		<span
			class="grid size-10 shrink-0 place-items-center rounded-lg border border-gold/55 text-gold"
			aria-hidden="true"><Scale class="size-5" /></span
		>
		<div class="min-w-0 flex-1">
			<p class="mono-label text-gold">
				Needs you{from && card.secondMate ? ` · ${mateName(card.secondMate.id)}` : ''}
			</p>
			<p class="mt-1 font-medium">{card.title}</p>
			{#if card.secondMate?.taskTitle && card.secondMate.taskTitle !== card.title}<p
					class="text-sm text-muted-foreground"
				>
					{card.secondMate.taskTitle}
				</p>{/if}
		</div>
	</div>
	<a
		class="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md bg-gold px-3.5 py-2 text-sm font-semibold text-background hover:opacity-90"
		href={cardHref(card.id)}
		data-testid="panel-needs-you-open">Review decision →</a
	>
</section>
