<script lang="ts">
	import { page } from '$app/state';
	import { LoaderCircle, MessagesSquare } from '@lucide/svelte';
	import { askedLine, askFleet, fleetReviews, topicHref } from '$lib/client/fleet-reviews';
	import type { FleetReviewsView } from '$lib/comms';

	/**
	 * *Ask the fleet to review*, under a task's pull request: puts the PR to one of the
	 * fleets this Mac is in, where it becomes a review topic everyone in the fleet sees.
	 * Once asked, where it stands and a link to its topic on Fleet → Comms; a PR no longer
	 * open can't be asked for. Nothing shows
	 * while Fleet is off or this Mac is in no fleet. The PR is the task's own: the server
	 * never takes an address from here.
	 */
	let { taskId, prUrl, open }: { taskId: string; prUrl: string; open: boolean } = $props();

	let view = $state<FleetReviewsView | null>(null);
	let fleet = $state('');
	let busy = $state(false);
	let failure = $state('');

	$effect(() => {
		void prUrl;
		const id = taskId;
		void fleetReviews({ task: id }, page.data.fleetComms === true).then((v) => {
			if (id !== taskId) return;
			view = v;
			fleet = v?.optIn?.fleet ?? v?.fleets[0]?.slug ?? '';
		});
	});

	const nameOf = (slug: string) => view?.fleets.find((f) => f.slug === slug)?.name ?? slug;
	const notAsked = $derived(
		view ? view.fleets.filter((f) => !view!.asked.some((a) => a.fleet === f.slug)) : []
	);
	$effect(() => {
		if (notAsked.length && !notAsked.some((f) => f.slug === fleet)) fleet = notAsked[0].slug;
	});

	async function ask() {
		if (!fleet || busy) return;
		busy = true;
		failure = '';
		try {
			const got = await askFleet(fleet, taskId, page.data.sessionToken as string);
			if (view)
				view = {
					...view,
					asked: [...view.asked.filter((a) => a.fleet !== got.asked.fleet), got.asked]
				};
		} catch (e) {
			failure = (e as Error).message;
		} finally {
			busy = false;
		}
	}
</script>

{#if view}
	<div class="mt-3 space-y-2 text-sm" data-testid="fleet-review">
		{#each view.asked as a (a.fleet)}
			<p class="flex flex-wrap items-center gap-x-2 gap-y-1" data-testid="fleet-review-asked">
				<MessagesSquare class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
				<span>{nameOf(a.fleet)}</span>
				<span class="text-muted-foreground">· {askedLine(a)}</span>
				<a href={topicHref(a)} class="touch-target text-sea hover:underline">Open in Comms</a>
			</p>
		{/each}
		{#if open && notAsked.length}
			<div class="flex flex-wrap items-center gap-2">
				{#if notAsked.length > 1}
					<label class="sr-only" for="fleet-review-fleet">Fleet</label>
					<select
						id="fleet-review-fleet"
						class="h-8 rounded-md border bg-background px-2 text-sm"
						bind:value={fleet}
						disabled={busy}
					>
						{#each notAsked as f (f.slug)}<option value={f.slug}>{f.name}</option>{/each}
					</select>
				{/if}
				<button
					type="button"
					class="inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-sm hover:bg-muted disabled:opacity-60"
					onclick={ask}
					disabled={busy || !fleet}
					data-testid="fleet-review-ask"
					>{#if busy}<LoaderCircle
							class="size-3.5 animate-spin"
							aria-hidden="true"
						/>{:else}<MessagesSquare class="size-3.5" aria-hidden="true" />{/if}Ask {notAsked.length ===
					1
						? notAsked[0].name
						: 'the fleet'} to review</button
				>
			</div>
			<p class="text-xs text-muted-foreground">
				Everyone in the fleet sees the PR’s title, size and link. Nothing else from this task is
				shared.
			</p>
		{/if}
		{#if failure}<p class="text-danger" role="alert">{failure}</p>{/if}
	</div>
{/if}
