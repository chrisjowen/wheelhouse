<script lang="ts">
	import { page } from '$app/state';
	import { live } from '$lib/client/live.svelte';
	import { wheelhouseTransport } from '$lib/client/fleet-comms';
	import { accessRemoved, type FleetsView } from '$lib/fleets';
	import type { SlotEntry } from '$lib/plugins/types';
	import PluginElement from '$lib/components/wh/plugins/PluginElement.svelte';
	import AccessRemoved from '$lib/components/wh/fleet/journey/AccessRemoved.svelte';
	import FleetSwitch from '$lib/components/wh/fleet/journey/FleetSwitch.svelte';
	import NoFleet from '$lib/components/wh/fleet/journey/NoFleet.svelte';

	/**
	 * Fleet → Comms: the fleet's conversations (its crew room, PRs asked to be reviewed,
	 * questions) and who is around, drawn by Fleetyard's own `<fleet-comms>` element, which
	 * the Fleet plugin vendors as its UI bundle, so it looks and behaves as it does on
	 * fleetyard.io. It reads and posts through Wheelhouse's own server, signed with this
	 * Mac's pairing, and hears the fleet live on Wheelhouse's event stream, from the
	 * connector's socket. Only what is posted here is shared; nothing this Mac runs is.
	 */
	let { data } = $props();
	const fleets = $derived(data.fleets as FleetsView);
	const fleet = $derived(fleets.current);
	let notice = $state('');
	let failure = $state('');

	/** One transport per fleet shown: switching fleets starts the element again. */
	const transport = $derived.by(() => {
		if (!fleet) return null;
		const t = wheelhouseTransport({
			slug: fleet.slug,
			token: () => page.data.sessionToken as string,
			listen: (fn) => live.onComms(fn),
			notice: (text) => (notice = text)
		});
		const snapshot = t.snapshot.bind(t);
		// A link to one topic (`?topic=`, as a task's *Open in Comms* makes) opens on it: the
		// element starts on its `data-topic`, which a plugin element is not given.
		let wanted = page.url.searchParams.get('topic');
		t.snapshot = async () => {
			try {
				const s = await snapshot();
				failure = '';
				const el = document.querySelector<HTMLElement & { current?: string; picked?: boolean }>(
					'fleet-comms'
				);
				if (wanted && el && !el.current && s.topics.some((x) => x.id === wanted)) {
					el.current = wanted;
					el.picked = true;
				}
				wanted = null;
				return s;
			} catch (e) {
				failure = (e as Error).message;
				throw e;
			}
		};
		return t;
	});

	const entry = $derived<SlotEntry>({
		key: 'fleet/comms',
		slot: 'nav.section',
		pluginId: 'fleet',
		contributionId: 'comms',
		title: 'Comms',
		order: 0,
		step: null,
		projectId: null,
		render: { element: 'fleet-comms' },
		ui: data.ui,
		badge: null,
		content: { available: true, value: null, source: 'Fleetyard', observedAt: '' }
	} as SlotEntry);
</script>

<svelte:head><title>Comms · Fleet · Wheelhouse</title></svelte:head>

{#if !fleet || !fleets.list}
	<NoFleet {fleets} title="Comms" />
{:else}
	<FleetSwitch fleets={fleets.list.fleets} current={fleet} />
	{#if accessRemoved(fleet)}<AccessRemoved {fleet} shipId={fleets.list.ship.id} />{/if}
	{#if notice}
		<p
			class="mt-4 flex items-start justify-between gap-3 rounded-md border border-hair bg-muted/30 px-4 py-3 text-sm"
			role="status"
			data-testid="fleet-comms-notice"
		>
			<span>{notice}</span>
			<button
				type="button"
				class="text-xs text-muted-foreground underline"
				onclick={() => (notice = '')}>Dismiss</button
			>
		</p>
	{/if}
	{#if failure}
		<p class="mt-4 text-sm text-danger" role="alert" data-testid="fleet-comms-failure">
			{failure}
		</p>
	{/if}
	<div class="fleet-comms mt-4" data-testid="fleet-comms">
		{#key fleet.slug}
			<PluginElement {entry} data={{ transport }} />
		{/key}
	</div>
{/if}

<style>
	/* The view fills the window as it does on fleetyard.io, below Wheelhouse's taller header and panel. */
	.fleet-comms :global(.fc-b) {
		height: max(32rem, calc(100dvh - 21rem));
	}
</style>
