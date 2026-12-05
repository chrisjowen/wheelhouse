<script lang="ts">
	import { Monitor } from '@lucide/svelte';
	import { page } from '$app/state';
	import { inbox } from '$lib/client/inbox.svelte';
	import { currentFleet, live } from '$lib/client/live.svelte';
	import { mateNames, withMateNames } from '$lib/client/matenames.svelte';
	import {
		mateActivity,
		mateStatus,
		mateTaskList,
		mateWhere,
		pressingDecision,
		taskStatus
	} from '$lib/fleetpanels';
	import type { InboxView } from '$lib/inbox';
	import StopMate from '$lib/components/wh/fleet/StopMate.svelte';
	import MateHostDetails from '$lib/components/wh/fleet/panels/MateHostDetails.svelte';
	import MateMark from '$lib/components/wh/fleet/panels/MateMark.svelte';
	import NeedsYou from '$lib/components/wh/fleet/panels/NeedsYou.svelte';
	import PanelCounts from '$lib/components/wh/fleet/panels/PanelCounts.svelte';
	import PanelDetails from '$lib/components/wh/fleet/panels/PanelDetails.svelte';
	import PanelPill from '$lib/components/wh/fleet/panels/PanelPill.svelte';
	import SecondMateCard from '$lib/components/wh/mates/SecondMateCard.svelte';

	/**
	 * One second mate's own page (Fleet panels only; hooks answer 404 while the flag is off):
	 * its state and work at a glance, the one question it waits on you for, a short list of
	 * its tasks and doings, and its host and the full card (peek, pull requests, rename) folded away.
	 */
	const id = $derived(page.params.id ?? '');
	const fleet = $derived(currentFleet());
	const mate = $derived(fleet?.secondMates.find((m) => m.id === id) ?? null);
	const alias = $derived(mateNames.names[id] ?? null);
	const status = $derived(mate ? mateStatus(mate) : null);
	const decision = $derived(
		pressingDecision(inbox.shown(live.now, page.data.inbox as InboxView | null).shown, live.now, id)
	);
	const tasks = $derived(mate ? mateTaskList(mate) : []);
	const total = $derived(mate ? mate.inFlight.length + mate.queued.length + mate.landed.length : 0);
	const activity = $derived(mate ? mateActivity(mate, live.now) : []);
</script>

<svelte:head><title>{id} · Second mates · Wheelhouse</title></svelte:head>

<main class="px-4 py-6 sm:px-6 lg:px-10">
	<p class="mono-label">
		<a class="hover:text-foreground" href="/fleet">Fleet</a> ·
		<a class="hover:text-foreground" href="/second-mates">Second mates</a> · {id}
	</p>
	<h1 class="mt-2 text-[2.1rem] leading-tight break-words" data-testid="mate-title">
		{alias ? `${id} ` : id}{#if alias}<em class="text-[0.7em] text-muted-foreground">· {alias}</em
			>{/if}
	</h1>

	{#if mate && status}
		<p class="mt-1 text-sm text-muted-foreground">
			Second mate on {mateWhere(mate).toLowerCase() === 'this computer'
				? 'this computer'
				: mateWhere(mate)}.
		</p>
		{#if fleet?.stale && fleet.staleReason}
			<p class="mt-3 text-sm text-warning">{fleet.staleReason}</p>
		{/if}

		<div class="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
			<div class="min-w-0">
				<section class="rounded-lg border bg-card" data-testid="mate-summary">
					<div class="flex flex-wrap items-center gap-3 px-4 py-3">
						<span class="flex min-w-0 flex-1 items-center gap-3"><MateMark id={mate.id} /></span>
						<PanelPill tone={status.tone} text={status.text} testid="mate-status" />
						{#each mate.projects.slice(0, 2) as p (p)}
							<span
								class="hidden rounded-full border border-hair px-2 py-0.5 font-mono text-xs sm:inline"
								>{p}</span
							>
						{/each}
					</div>
					<div class="border-t border-hair">
						<PanelCounts
							testid="mate-counts"
							items={[
								{ n: mate.inFlight.length, label: 'In progress' },
								{ n: mate.queued.length, label: 'Queued' },
								{ n: mate.captainDecisions, label: 'Needs you', need: true }
							]}
						/>
					</div>
				</section>

				{#if decision}
					<div class="mt-4"><NeedsYou card={decision} from={false} /></div>
				{/if}

				<div class="mt-8 flex items-baseline justify-between gap-3">
					<h2 class="section-label flex-1">Tasks</h2>
					{#if total}<span class="text-xs text-muted-foreground">{tasks.length} of {total}</span
						>{/if}
				</div>
				{#if tasks.length}
					<ul class="mt-3 divide-y divide-hair rounded-lg border bg-card" data-testid="mate-tasks">
						{#each tasks as { task, lane } (task.id)}
							{@const s = taskStatus(task, lane)}
							<li>
								<a
									class="flex items-center gap-3 px-4 py-3 hover:bg-muted/30"
									href="/tasks/{encodeURIComponent(`${task.id}@${mate.id}`)}"
								>
									<span class="shrink-0 font-mono text-xs font-semibold text-gold">{task.id}</span>
									<span class="min-w-0 flex-1 truncate text-sm">{task.title}</span>
									<PanelPill tone={s.tone} text={s.text} />
								</a>
							</li>
						{/each}
					</ul>
				{:else}
					<p class="mt-3 rounded-lg border bg-card px-4 py-3 text-sm text-muted-foreground">
						No tasks in its home right now.
					</p>
				{/if}
			</div>

			<div class="min-w-0">
				<h2 class="section-label">Recent activity</h2>
				{#if activity.length}
					<ol class="mt-3 grid gap-0" data-testid="mate-activity">
						{#each activity as a, i (i)}
							<li class="relative grid grid-cols-[1rem_6rem_minmax(0,1fr)] gap-2 pb-4 text-sm">
								{#if i < activity.length - 1}<span
										class="absolute top-3.5 bottom-0 left-[0.27rem] w-px bg-hair"
										aria-hidden="true"
									></span>{/if}
								<span
									class="relative mt-1.5 size-2.5 rounded-full {i === 0 ? 'bg-success' : 'bg-hair'}"
									aria-hidden="true"
								></span>
								<span class="text-xs text-muted-foreground">{a.when}</span>
								<span class="min-w-0 break-words">{withMateNames(a.text)}</span>
							</li>
						{/each}
					</ol>
				{:else}
					<p class="mt-3 text-sm text-muted-foreground">Nothing reported yet.</p>
				{/if}

				<PanelDetails summary="Connection and host details" icon={Monitor} testid="mate-details">
					<MateHostDetails {mate} />
					<div class="mt-5">
						<SecondMateCard {mate} now={live.now}>
							{#snippet actions()}{#if mate.link}<StopMate {mate} />{/if}{/snippet}
						</SecondMateCard>
					</div>
				</PanelDetails>
			</div>
		</div>
	{:else if fleet?.collectedAt}
		<p class="mt-6 rounded-lg border bg-card p-5 text-muted-foreground" data-testid="mate-missing">
			Firstmate runs no second mate called {id}.
			<a class="underline" href="/second-mates">Every second mate</a>.
		</p>
	{:else}
		<p class="mt-6 rounded-lg border bg-card p-5 text-muted-foreground" aria-busy="true">
			Reading Firstmate…
		</p>
	{/if}
</main>
