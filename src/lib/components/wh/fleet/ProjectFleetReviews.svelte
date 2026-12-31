<script lang="ts">
	import { page } from '$app/state';
	import { fleetReviews, setProjectReviews } from '$lib/client/fleet-reviews';
	import { selectedFleet } from '$lib/client/fleets';
	import type { FleetReviewsView } from '$lib/comms';

	/**
	 * A project's *Ask the fleet to review PRs from this project*: off unless the captain
	 * turns it on. On, each PR its tasks raise from now on is put to the fleet selected in the
	 * header when it was turned on, once it is ready (not a draft), as *Ask the fleet to review*
	 * on the task would; the PRs it has already are left alone. Nothing shows while Fleet is off
	 * or this Mac is in no fleet.
	 */
	let { projectId }: { projectId: string } = $props();

	let view = $state<FleetReviewsView | null>(null);
	let busy = $state(false);
	let failure = $state('');

	$effect(() => {
		const id = projectId;
		void fleetReviews({ project: id }, page.data.fleetComms === true).then((v) => {
			if (id !== projectId) return;
			view = v;
		});
	});

	const on = $derived(!!view?.optIn);
	/** The fleet it asks: the one it was turned on for, else the one selected in the header. */
	const fleet = $derived(
		view?.optIn?.fleet ?? view?.fleets.find((f) => f.slug === selectedFleet())?.slug ?? ''
	);
	const fleetName = $derived(view?.fleets.find((f) => f.slug === fleet)?.name ?? fleet);

	async function change(next: string | null) {
		if (busy || !view) return;
		busy = true;
		failure = '';
		try {
			const got = await setProjectReviews(projectId, next, page.data.sessionToken as string);
			view = { ...view, optIn: got.optIn };
		} catch (e) {
			failure = (e as Error).message;
		} finally {
			busy = false;
		}
	}
</script>

{#if view}
	<section
		class="mt-10 max-w-3xl"
		aria-labelledby="fleet-review"
		data-testid="project-fleet-review"
	>
		<h2 id="fleet-review" class="text-sm font-medium">Fleet review</h2>
		<div class="mt-3 rounded-xl border p-4">
			<label class="flex items-start gap-3">
				<input
					type="checkbox"
					class="mt-1 size-4 accent-sea"
					checked={on}
					disabled={busy || !fleet}
					onchange={(e) => change(e.currentTarget.checked ? fleet : null)}
					data-testid="project-fleet-review-toggle"
				/>
				<span>
					<span class="font-medium">Ask the fleet to review PRs from this project</span>
					<span class="mt-1 block text-sm text-muted-foreground">
						Each pull request its tasks raise from now on is posted to the fleet’s comms as a review
						request once it is ready, and closes there when it merges. Its title, size and link are
						shared; nothing else from the task is. Off, you can still ask from a task’s page.
					</span>
				</span>
			</label>
			{#if fleet}
				<p class="mt-2 pl-7 text-sm text-muted-foreground" data-testid="project-fleet-review-fleet">
					{on ? 'Asks' : 'Would ask'}
					{fleetName}{on ? '' : ', the fleet selected in the header'}.
				</p>
			{:else}
				<p class="mt-2 pl-7 text-sm text-muted-foreground" data-testid="project-fleet-review-fleet">
					Select a fleet in the header’s Fleet switcher to turn this on.
				</p>
			{/if}
			{#if failure}<p class="mt-2 pl-7 text-sm text-danger" role="alert">{failure}</p>{/if}
		</div>
	</section>
{/if}
