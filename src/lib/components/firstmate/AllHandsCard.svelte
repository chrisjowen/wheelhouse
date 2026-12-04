<script lang="ts">
	/**
	 * The All hands card a reply of Firstmate's can hold (lib/chat/allhands.ts):
	 * the fleet's watch headline, then every crew mustered on its plank, its
	 * captain first (Firstmate, or the second mate), each crewmember posed from
	 * its work as On deck poses it, whoever needs the captain at the front and
	 * jumping. Under them, what needs the captain, up to three. It reads the
	 * fleet live, so it is never out of date. A crewmember opens its task (a
	 * call, On deck's card for it); a crew, or Open On deck, brings On deck
	 * forward for it.
	 */
	import { page } from '$app/state';
	import { calls } from '$lib/client/calls.svelte';
	import { currentFleet } from '$lib/client/live.svelte';
	import { inbox } from '$lib/client/inbox.svelte';
	import { mateNames } from '$lib/client/matenames.svelte';
	import { slideout } from '$lib/client/slideout.svelte';
	import { headline } from '$lib/harbour';
	import { escalated, type InboxView } from '$lib/inbox';
	import { ALL_CREWS, crewmateOf, crewsOf, deckOf, type DeckLine } from '$lib/ondeck';
	import { captainOf, staggerOf } from '$lib/pirates';
	import type { TaskSummary } from '$lib/types';
	import CrewAvatar from './CrewAvatar.svelte';

	let { tasks, now }: { tasks: TaskSummary[]; now: number } = $props();

	/** The most crew a plank shows; the rest are counted. */
	const PLANK = 12;

	const seed = $derived(page.data.inbox as InboxView | undefined);
	const inboxView = $derived(inbox.view(seed));
	const decisions = $derived(
		inboxView?.available
			? { shown: inbox.shown(now, seed).shown.filter(escalated), all: inboxView.cards }
			: null
	);
	const deck = $derived(deckOf(tasks, now, decisions));
	const aboard = $derived([...deck.needs, ...deck.withFirstmate, ...deck.under, ...deck.landed]);
	const crews = $derived(
		crewsOf(currentFleet()?.secondMates ?? [], aboard, mateNames.names)
			.map((c) => ({ crew: c, hands: aboard.filter((l) => l.crew === c.id) }))
			.filter((g) => g.hands.length)
	);
	const needing = $derived(new Set(deck.needs.map((l) => l.key)));
	const asks = $derived(deck.needs.slice(0, 3));

	function open(l: DeckLine) {
		if (l.kind === 'decision') calls.jump = l.card.id;
		else slideout.openTask(l.task.id);
	}
</script>

<section
	class="w-full max-w-[min(100%,40rem)] rounded-lg border border-l-[3px] border-l-brass bg-card px-4 pt-3 pb-3.5"
	aria-label="All hands"
	data-all-hands
>
	<p
		class="flex items-center gap-2 text-[0.7rem] font-semibold tracking-[0.12em] text-brass uppercase"
	>
		<svg viewBox="0 0 20 13" class="h-3 w-5 shrink-0" aria-hidden="true"
			><rect width="20" height="13" rx="1" fill="currentColor" /><circle
				cx="10"
				cy="5.2"
				r="2.6"
				fill="var(--card)"
			/><rect x="8.6" y="6.6" width="2.8" height="1.6" fill="var(--card)" /><path
				stroke="var(--card)"
				stroke-width="1.2"
				d="M5.6 8.4 L14.4 11.4 M14.4 8.4 L5.6 11.4"
			/></svg
		>All hands<span class="ml-auto font-normal tracking-normal text-muted-foreground normal-case"
			>Live</span
		>
	</p>
	<p class="mt-1 font-title text-xl leading-snug" data-all-hands-headline>{headline(deck.h)}</p>

	{#if crews.length}
		<div class="mt-4 flex flex-wrap gap-x-6 gap-y-4">
			{#each crews as g (g.crew.id)}
				{@const you = g.hands.filter((l) => needing.has(l.key)).length}
				<div class="flex max-w-full min-w-0 flex-col gap-1" data-muster={g.crew.id}>
					<button
						type="button"
						class="flex cursor-pointer items-center gap-1.5 self-start rounded-md px-1 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
						title="Show {g.crew.label}’s work On deck"
						onclick={() => (calls.muster = g.crew.id)}
						><span class="font-semibold text-foreground">{g.crew.short}</span>
						{#if you}<span class="text-sea">· {you} {you === 1 ? 'needs' : 'need'} you</span
							>{:else}<span>· {g.hands.length}</span>{/if}</button
					>
					<div
						class="flex min-h-11 flex-wrap items-end gap-x-1 gap-y-3 border-b-[3px] border-gold/40 px-1.5 pt-3"
						role="group"
						aria-label="{g.crew.label}’s crew"
					>
						<button
							type="button"
							class="mr-1.5 cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
							aria-label="{g.crew.label}, captain: show their work On deck"
							onclick={() => (calls.muster = g.crew.id)}
							><CrewAvatar
								look={captainOf(g.crew.id)}
								pose="idle"
								class="h-[2.6rem] w-[2.1rem]"
							/></button
						>
						{#each g.hands.slice(0, PLANK) as l (l.key)}
							{@const m = crewmateOf(l)}
							<button
								type="button"
								class="cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
								aria-label="{l.text}: {m.label}"
								title="{l.text}: {m.label}"
								data-all-hands-crew={l.key}
								onclick={() => open(l)}
								><CrewAvatar
									look={m.look}
									pose={m.pose}
									stagger={staggerOf(l.key)}
									class="h-[2.35rem] w-[1.85rem]"
								/></button
							>
						{/each}
						{#if g.hands.length > PLANK}<span class="pb-1 text-xs text-muted-foreground"
								>+{g.hands.length - PLANK}</span
							>{/if}
					</div>
				</div>
			{/each}
		</div>
	{:else}
		<p class="mt-2 text-sm text-muted-foreground">No one at work.</p>
	{/if}

	{#if asks.length}
		<ul class="mt-3 border-t border-hair pt-1.5" aria-label="Needs you">
			{#each asks as l (l.key)}
				{@const m = crewmateOf(l)}
				<li>
					<button
						type="button"
						class="flex w-full cursor-pointer items-center gap-2 rounded-md px-1 py-1.5 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
						onclick={() => open(l)}
						><CrewAvatar look={m.look} pose={m.pose} face class="h-[1.1rem] w-5" /><span
							class="min-w-0 flex-1 truncate text-sm">{l.text}</span
						><span class="shrink-0 text-xs font-semibold text-sea">{m.label} ›</span></button
					>
				</li>
			{/each}
		</ul>
	{/if}
	<button
		type="button"
		class="mt-3 cursor-pointer rounded-md border px-3 py-1.5 text-sm transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring max-md:min-h-11"
		onclick={() => (calls.muster = ALL_CREWS)}>Open On deck</button
	>
</section>
