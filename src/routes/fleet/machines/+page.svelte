<script lang="ts">
	import { Cloud, Hourglass, RadioTower, Settings2 } from '@lucide/svelte';
	import {
		accessRemoved,
		shipFleets,
		type FleetMachine,
		type FleetMachines,
		type FleetsResult,
		type FleetsView
	} from '$lib/fleets';
	import PanelHead from '$lib/components/wh/fleet/panels/PanelHead.svelte';
	import AccessRemoved from '$lib/components/wh/fleet/journey/AccessRemoved.svelte';
	import FleetSwitch from '$lib/components/wh/fleet/journey/FleetSwitch.svelte';
	import MachineCard from '$lib/components/wh/fleet/journey/MachineCard.svelte';
	import NoFleet from '$lib/components/wh/fleet/journey/NoFleet.svelte';
	import RemoveMachine from '$lib/components/wh/fleet/journey/RemoveMachine.svelte';

	/**
	 * Fleet → Firstmates & machines: the captain's own machines first (this Mac with the
	 * fleets it is in, each of theirs out of this fleet or back in it, their own call), then
	 * the team's, status only: whether each is on and how many tasks its Firstmate has
	 * moving, never their terminals. An owner or admin removes someone else's machine on
	 * Fleetyard. Cloud second mates have their own page.
	 */
	let { data } = $props();
	const fleets = $derived(data.fleets as FleetsView);
	const machines = $derived(data.machines as FleetsResult<FleetMachines> | null);
	const now = Date.now();
	const fleet = $derived(fleets.current);
	const all = $derived(machines?.ok ? machines.value : null);
	const org = $derived(fleet?.kind === 'company');
	const yours = $derived(
		[...(all?.machines.filter((m) => m.yours) ?? [])].sort(
			(a, b) => Number(b.thisShip) - Number(a.thisShip)
		)
	);
	const outside = $derived(all?.yoursOutside ?? []);
	const theirs = $derived(all?.machines.filter((m) => !m.yours) ?? []);
	const shipChips = $derived(
		shipFleets(fleets.list).map((f) => (f.kind === 'personal' ? 'Just me' : f.name))
	);
	const otherFleets = $derived(
		shipFleets(fleets.list)
			.filter((f) => f.slug !== fleet?.slug)
			.map((f) => (f.kind === 'personal' ? 'your own fleet' : f.name))
	);
	const live = (ms: FleetMachine[]) => ms.filter((m) => m.status.tone !== 'off').length;
	const firstName = (name: string) => name.split(/\s+/)[0] ?? name;
</script>

<svelte:head><title>Firstmates & machines · Fleet · Wheelhouse</title></svelte:head>

{#if !fleet || !fleets.list}
	<NoFleet {fleets} title="Firstmates & machines" />
{:else}
	<PanelHead
		kicker="Fleet · {fleet.name}"
		title="Firstmates &"
		gold="machines"
		sub="Whether each is on, and how much its Firstmate has moving. Terminals stay with their owners."
		testid="fleet-title"
	>
		{#snippet aside()}
			{#if all?.manage}<a
					class="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-muted/60"
					href={all.manage}
					target="_blank"
					rel="noreferrer noopener"
					data-testid="fleet-machines-manage"
					><Settings2 class="size-4" aria-hidden="true" />Fleetyard ↗</a
				>{/if}
		{/snippet}
	</PanelHead>

	<FleetSwitch fleets={fleets.list.fleets} current={fleet} />
	{#if accessRemoved(fleet)}<AccessRemoved {fleet} shipId={fleets.list.ship.id} />{/if}

	{#if machines && !machines.ok}
		<p class="mt-6 text-sm text-danger" role="alert">{machines.message}</p>
	{:else if all}
		<section class="mt-6" aria-labelledby="fleet-yours-title" data-testid="fleet-machines-yours">
			<h2 id="fleet-yours-title" class="section-label">
				Yours <span class="font-normal normal-case"
					>· {live([...yours, ...outside])} of {yours.length + outside.length} on</span
				>
			</h2>
			<div class="mt-3 grid gap-3 lg:grid-cols-2">
				{#each yours as m (m.id)}
					<MachineCard machine={m} {now} chips={m.thisShip ? shipChips : []}>
						{#snippet actions()}
							{#if m.thisShip}<a
									class="inline-flex items-center gap-1.5 text-xs text-muted-foreground underline"
									href="/settings/remote"
									><RadioTower class="size-3.5" aria-hidden="true" />Remote access: you only</a
								>{/if}
							{#if org}<RemoveMachine
									{fleet}
									machine={m}
									action="remove"
									others={m.thisShip ? otherFleets : []}
								/>{/if}
						{/snippet}
					</MachineCard>
				{/each}
				{#each outside as m (m.id)}
					<MachineCard machine={m} {now} dim chips={m.thisShip ? shipChips : []}>
						{#snippet actions()}
							<span class="text-xs text-muted-foreground">Not in {fleet.name}.</span>
							<RemoveMachine {fleet} machine={m} action="connect" />
						{/snippet}
					</MachineCard>
				{/each}
			</div>
			{#if !yours.length && !outside.length}
				<p class="mt-3 text-sm text-muted-foreground">None of your machines is in this fleet.</p>
			{/if}
			{#if !org}
				<p class="mt-3 text-xs text-muted-foreground">
					Your own fleet has every machine of yours, with nothing to take out.
				</p>
			{/if}
		</section>

		{#if org}
			<section
				class="mt-8"
				aria-labelledby="fleet-theirs-title"
				data-testid="fleet-machines-theirs"
			>
				<h2 id="fleet-theirs-title" class="section-label">
					Your team’s <span class="font-normal normal-case"
						>· {live(theirs)} of {theirs.length} on</span
					>
				</h2>
				{#if theirs.length}
					<div class="mt-3 grid gap-3 lg:grid-cols-2">
						{#each theirs as m (m.id)}
							<MachineCard machine={m} {now}>
								{#snippet actions()}
									<span class="text-xs text-muted-foreground"
										>{firstName(m.owner.name)}’s terminals stay {firstName(m.owner.name)}’s.</span
									>
								{/snippet}
							</MachineCard>
						{/each}
					</div>
				{:else}
					<p class="mt-3 text-sm text-muted-foreground">
						Nobody else has a machine in this fleet yet.
					</p>
				{/if}
				<p class="mt-3 text-xs text-muted-foreground">
					Only its owner takes a machine out here. An owner or admin of the fleet removes someone
					else’s on Fleetyard.
				</p>
			</section>
		{/if}

		<section class="mt-8" aria-labelledby="fleet-cloud-title">
			<h2 id="fleet-cloud-title" class="section-label">Cloud machines</h2>
			<a
				class="mt-3 flex items-start gap-3 rounded-lg border border-dashed bg-card px-4 py-4 hover:bg-muted/40"
				href="/fleet/mates"
				data-testid="fleet-card-mates"
			>
				<Cloud class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
				<span class="min-w-0 flex-1">
					<span class="block font-medium">Cloud second mates</span>
					<span class="block text-sm text-muted-foreground"
						>A Firstmate on a cloud machine that works while this computer sleeps. Who may start
						one, and the monthly cap, are set on Fleetyard.</span
					>
				</span>
				<Hourglass class="size-3.5 text-muted-foreground" aria-hidden="true" />
			</a>
		</section>
	{/if}
{/if}
