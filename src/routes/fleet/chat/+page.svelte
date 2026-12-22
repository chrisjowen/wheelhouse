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
	 * Fleet → Chat: the fleet's Crew room and topic channels, where its people and their first
	 * mates talk (the crew chat contract), drawn by Fleetyard's own `<fleet-chat>` element, which
	 * the Fleet plugin vendors in its UI bundle, so it looks and behaves as it does on Fleetyard.
	 * It reads and writes through Wheelhouse's own server, signed with this Mac's pairing, and
	 * hears the fleet live on Wheelhouse's event stream, from the connector's socket. The
	 * captain's first mate posts here with `wheelhouse fleet chat post`, labelled as theirs.
	 * Only what is posted here is shared; nothing this Mac runs is.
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
		// A link to one channel (`?topic=`) opens on it: the element starts on its `data-topic`,
		// which a plugin element is not given.
		let wanted = page.url.searchParams.get('topic');
		t.snapshot = async () => {
			try {
				const s = await snapshot();
				failure = '';
				const el = document.querySelector<HTMLElement & { current?: string; pane?: string }>(
					'fleet-chat'
				);
				if (wanted && el && s.topics.some((x) => x.id === wanted)) {
					el.current = wanted;
					el.pane = 'main';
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
		key: 'fleet/chat',
		slot: 'nav.section',
		pluginId: 'fleet',
		contributionId: 'chat',
		title: 'Chat',
		order: 0,
		step: null,
		projectId: null,
		render: { element: 'fleet-chat' },
		ui: data.ui,
		badge: null,
		content: { available: true, value: null, source: 'Fleetyard', observedAt: '' }
	} as SlotEntry);
</script>

<svelte:head><title>Chat · Fleet · Wheelhouse</title></svelte:head>

{#if !fleet || !fleets.list}
	<div class="px-4 py-6 sm:px-6 lg:px-10"><NoFleet {fleets} title="Chat" /></div>
{:else}
	<!-- What sits above the chat keeps the page's gutter; the chat itself runs edge to edge. -->
	<div class="px-4 empty:hidden sm:px-6 lg:px-10 [&>:last-child]:mb-4">
		<FleetSwitch fleets={fleets.list.fleets} current={fleet} />
		{#if accessRemoved(fleet)}<AccessRemoved {fleet} shipId={fleets.list.ship.id} />{/if}
		{#if notice}
			<p
				class="mt-4 flex items-start justify-between gap-3 rounded-md border border-hair bg-muted/30 px-4 py-3 text-sm"
				role="status"
				data-testid="fleet-chat-notice"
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
			<p class="mt-4 text-sm text-danger" role="alert" data-testid="fleet-chat-failure">
				{failure}
			</p>
		{/if}
	</div>
	<div class="fleet-chat min-h-0 flex-1" data-testid="fleet-chat">
		{#key fleet.slug}
			<PluginElement {entry} data={{ transport }} />
		{/key}
	</div>
{/if}

<style>
	/* The chat fills what the page leaves below the fleet switcher, flat like Firstmate's own chat. */
	.fleet-chat :global(.fct) {
		height: 100%;
		border: 0;
		border-radius: 0;
		box-shadow: none;
	}
	/* The fleet's members are on Fleet → People, not beside the chat, where they looked clickable. */
	.fleet-chat :global(.fct-sect[data-section='crew']) {
		display: none;
	}
</style>
