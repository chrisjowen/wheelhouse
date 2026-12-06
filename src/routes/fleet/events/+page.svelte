<script lang="ts">
	import { Bell, Settings2 } from '@lucide/svelte';
	import { page } from '$app/state';
	import { fleetsChange } from '$lib/client/fleets';
	import {
		accessRemoved,
		type EventRoute,
		type FleetEvents,
		type FleetsResult,
		type FleetsView
	} from '$lib/fleets';
	import { sinceText } from '$lib/fleetpanels';
	import PanelHead from '$lib/components/wh/fleet/panels/PanelHead.svelte';
	import PanelPill from '$lib/components/wh/fleet/panels/PanelPill.svelte';
	import AccessRemoved from '$lib/components/wh/fleet/journey/AccessRemoved.svelte';
	import FleetSwitch from '$lib/components/wh/fleet/journey/FleetSwitch.svelte';
	import NoFleet from '$lib/components/wh/fleet/journey/NoFleet.svelte';

	/**
	 * Fleet → Events: what came into the fleet the captain is looking at, from which source, and
	 * where each source's events reach them: their Firstmate, their morning brief, or not at all.
	 * The routes are the captain's own, set here; the sources and their secrets are set on
	 * Fleetyard by an owner or admin (wheelhouse-cloud docs/events.md). An event never makes
	 * Firstmate act by itself.
	 */
	let { data } = $props();
	const fleets = $derived(data.fleets as FleetsView);
	const fleet = $derived(fleets.current);
	const result = $derived(data.events as FleetsResult<FleetEvents> | null);
	let fresh = $state<FleetEvents | null>(null);
	const events = $derived(fresh ?? (result?.ok ? result.value : null));
	const now = Date.now();
	let busy = $state<string | null>(null);
	let error = $state('');

	$effect(() => {
		void data.events;
		fresh = null;
	});

	const ROUTES: { value: EventRoute; label: string; says: string }[] = [
		{
			value: 'firstmate',
			label: 'My Firstmate',
			says: 'Firstmate hears it, and tells you or notes it.'
		},
		{ value: 'brief', label: 'Morning brief', says: 'Kept for your morning brief.' },
		{ value: 'off', label: 'Not me', says: 'It never reaches you.' }
	];
	/** Where an event taken in went, for the captain, as the feed says it. */
	const FOR: Record<EventRoute, string> = {
		firstmate: 'for your Firstmate',
		brief: 'for your morning brief',
		off: 'not for you'
	};
	const OUTCOME: Record<string, { tone: 'ok' | 'idle' | 'need' | 'trouble'; text: string }> = {
		accepted: { tone: 'ok', text: 'Taken' },
		test: { tone: 'idle', text: 'Test' },
		held_back: { tone: 'idle', text: 'Held back' },
		limited: { tone: 'need', text: 'Over a limit' },
		replay: { tone: 'idle', text: 'Repeat' },
		bad_signature: { tone: 'trouble', text: 'Bad signature' },
		too_large: { tone: 'trouble', text: 'Too large' }
	};
	const outcome = (o: string) => OUTCOME[o] ?? { tone: 'idle' as const, text: o };
	/** A kind as it reads: `custom.deploy.finished` → `Deploy finished`. */
	const kindWords = (k: string) => {
		const w =
			k
				.replace(/^custom\./, '')
				.replace(/[._-]+/g, ' ')
				.trim() || 'event';
		return w[0]!.toUpperCase() + w.slice(1);
	};

	async function setRoute(source: string, route: EventRoute) {
		if (!fleet) return;
		busy = source;
		error = '';
		const r = await fleetsChange<FleetEvents>(
			page.data.sessionToken as string,
			`/v1/fleets/${encodeURIComponent(fleet.slug)}/events/routes`,
			{ source, route }
		);
		busy = null;
		if (!r.ok) {
			error = r.message;
			return;
		}
		fresh = r.value;
	}
</script>

<svelte:head><title>Events · Fleet · Wheelhouse</title></svelte:head>

{#if !fleet || !fleets.list}
	<NoFleet {fleets} title="Events" />
{:else}
	<PanelHead
		kicker="Fleet · {fleet.name}"
		title="Your"
		gold="events"
		sub="What comes into the fleet, and where each source reaches you. Sources and their secrets are kept on Fleetyard."
		testid="fleet-title"
	>
		{#snippet aside()}
			{#if events?.manage}<a
					class="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-muted/60"
					href="{events.manage}#sources"
					target="_blank"
					rel="noreferrer noopener"
					data-testid="fleet-events-manage"
					><Settings2 class="size-4" aria-hidden="true" />Sources on Fleetyard ↗</a
				>{/if}
		{/snippet}
	</PanelHead>

	<FleetSwitch fleets={fleets.list.fleets} current={fleet} />
	{#if accessRemoved(fleet)}<AccessRemoved {fleet} shipId={fleets.list.ship.id} />{/if}

	{#if result && !result.ok}
		<p class="mt-6 text-sm text-danger" role="alert">{result.message}</p>
	{:else if events && !events.on}
		<section class="surface mt-6 p-5 sm:p-6" data-testid="fleet-events-off">
			<p class="font-medium">No events in {fleet.name} yet.</p>
			<p class="mt-1 text-sm text-muted-foreground">{events.why}</p>
		</section>
	{:else if events}
		{#if !events.delivering}
			<p
				class="mt-6 rounded-md border border-hair bg-muted/30 px-4 py-3 text-sm text-muted-foreground"
				data-testid="fleet-events-not-delivering"
			>
				Fleetyard takes these events in and checks them, but doesn’t pass them on to ships yet. Your
				routes are kept for when it does.
			</p>
		{/if}
		{#if error}<p class="mt-4 text-sm text-danger" role="alert">{error}</p>{/if}

		<div class="mt-6 grid gap-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
			<section aria-labelledby="fleet-feed-title" data-testid="fleet-events-feed">
				<h2 id="fleet-feed-title" class="section-label">
					Feed <span class="font-normal normal-case">· the latest {events.feed.length}</span>
				</h2>
				{#if events.feed.length}
					<ol class="mt-3 divide-y divide-hair rounded-lg border bg-card">
						{#each events.feed as e (e.id)}
							<li
								class="flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-3"
								data-testid="fleet-event"
							>
								<Bell class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
								<div class="min-w-0 flex-1">
									<p class="text-sm font-medium">{kindWords(e.kind)}</p>
									<p class="mt-0.5 text-xs text-muted-foreground">
										{e.source.name} · {sinceText(new Date(e.at).toISOString(), now) ?? ''}
										{#if e.outcome === 'accepted'}· {FOR[e.route]}{/if}
									</p>
								</div>
								<PanelPill tone={outcome(e.outcome).tone} text={outcome(e.outcome).text} />
							</li>
						{/each}
					</ol>
				{:else}
					<p class="mt-3 text-sm text-muted-foreground">Nothing has come in yet.</p>
				{/if}
			</section>

			<section aria-labelledby="fleet-routes-title" data-testid="fleet-events-routes">
				<h2 id="fleet-routes-title" class="section-label">Who gets what</h2>
				<p class="mt-2 text-sm text-muted-foreground">
					Where each source’s events reach you. Yours alone: everyone in {fleet.name} chooses their own.
				</p>
				{#if events.sources.length}
					<ul class="mt-3 grid gap-3">
						{#each events.sources as s (s.id)}
							<li class="rounded-lg border bg-card px-4 py-3" data-testid="fleet-event-source">
								<div class="flex flex-wrap items-center gap-2">
									<p class="min-w-0 flex-1 truncate font-medium">{s.name}</p>
									{#if s.paused}<PanelPill tone="idle" text="Paused" />{/if}
								</div>
								<div
									class="mt-2 inline-flex flex-wrap rounded-md border border-hair p-0.5"
									role="radiogroup"
									aria-label="Where {s.name} reaches you"
								>
									{#each ROUTES as r (r.value)}
										<button
											type="button"
											role="radio"
											aria-checked={s.route === r.value}
											title={r.says}
											disabled={busy === s.id}
											class="rounded px-2.5 py-1 text-xs transition {s.route === r.value
												? 'bg-primary text-primary-foreground'
												: 'text-muted-foreground hover:bg-muted/60'}"
											onclick={() => s.route !== r.value && setRoute(s.id, r.value)}
											data-route={r.value}>{r.label}</button
										>
									{/each}
								</div>
							</li>
						{/each}
					</ul>
				{:else}
					<p class="mt-3 text-sm text-muted-foreground">
						{fleet.name} has no sources yet. An owner or admin adds them on Fleetyard.
					</p>
				{/if}
				<p class="mt-3 text-xs text-muted-foreground">
					An event never makes Firstmate act by itself: it tells you, or notes it.
				</p>
			</section>
		</div>
	{/if}
{/if}
