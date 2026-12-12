<script lang="ts">
	import { Plus, RadioTower, Settings2 } from '@lucide/svelte';
	import {
		accessRemoved,
		dollars,
		launchWho,
		shipFleets,
		type FleetCloud,
		type FleetMachine,
		type FleetMachines,
		type FleetsResult,
		type FleetsView
	} from '$lib/fleets';
	import PanelHead from '$lib/components/wh/fleet/panels/PanelHead.svelte';
	import AccessRemoved from '$lib/components/wh/fleet/journey/AccessRemoved.svelte';
	import CloudMachineCard from '$lib/components/wh/fleet/journey/CloudMachineCard.svelte';
	import FleetSwitch from '$lib/components/wh/fleet/journey/FleetSwitch.svelte';
	import MachineCard from '$lib/components/wh/fleet/journey/MachineCard.svelte';
	import NoFleet from '$lib/components/wh/fleet/journey/NoFleet.svelte';
	import RemoveMachine from '$lib/components/wh/fleet/journey/RemoveMachine.svelte';

	/**
	 * Fleet → Firstmates & machines: the captain's own machines first (this Mac with the
	 * fleets it is in, each of theirs out of this fleet or back in it, their own call), then
	 * the team's, status only: whether each is on and how many tasks its Firstmate has
	 * moving, never their terminals. An owner or admin removes someone else's machine on
	 * Fleetyard. Then the captain's cloud machines in the fleet, each ephemeral (deleted once
	 * idle) or kept, under the fleet's cloud policy, which an owner or admin sets on Fleetyard.
	 */
	let { data } = $props();
	const fleets = $derived(data.fleets as FleetsView);
	const machines = $derived(data.machines as FleetsResult<FleetMachines> | null);
	const cloudResult = $derived(data.cloud as FleetsResult<FleetCloud> | null);
	const cloud = $derived(cloudResult?.ok ? cloudResult.value : null);
	const live = (ms: { state: string }[]) => ms.filter((m) => m.state === 'running').length;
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
	const on = (ms: FleetMachine[]) => ms.filter((m) => m.status.tone !== 'off').length;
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
					>· {on([...yours, ...outside])} of {yours.length + outside.length} on</span
				>
			</h2>
			<div class="mt-3 grid gap-3 lg:grid-cols-2">
				{#each yours as m (m.id)}
					<MachineCard machine={m} {now} chips={m.thisShip ? shipChips : []}>
						{#snippet actions()}
							{#if m.thisShip}<a
									class="inline-flex items-center gap-1.5 text-xs text-muted-foreground underline"
									href="/fleet?tab=remote"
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
						>· {on(theirs)} of {theirs.length} on</span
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

		<section class="mt-8" aria-labelledby="fleet-cloud-title" data-testid="fleet-cloud">
			<div class="flex flex-wrap items-end justify-between gap-3">
				<h2 id="fleet-cloud-title" class="section-label">
					Cloud machines{#if cloud?.machines.length}
						<span class="font-normal normal-case"
							>· {live(cloud.machines)} of {cloud.machines.length} running</span
						>{/if}
				</h2>
				{#if cloud?.canLaunch}<a
						class="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-sm text-primary-foreground hover:bg-primary/85"
						href="/fleet/machines/new"
						data-testid="fleet-cloud-new"
						><Plus class="size-4" aria-hidden="true" />New cloud machine</a
					>{/if}
			</div>
			{#if cloudResult && !cloudResult.ok}
				<p class="mt-3 text-sm text-danger" role="alert">{cloudResult.message}</p>
			{:else if cloud}
				<p class="mt-2 max-w-prose text-sm text-muted-foreground" data-testid="fleet-cloud-policy">
					{#if cloud.policy.on}
						A second mate on a machine of its own, working while this computer sleeps. {launchWho(
							cloud.policy.who
						)} may launch one for {fleet.name}; new ones are {cloud.policy.ephemeralDefault
							? 'ephemeral, deleted once idle'
							: 'kept, stopped when idle'}.
					{:else}
						Cloud machines are off for {fleet.name}.
					{/if}
					{#if cloud.why && cloud.policy.on}<span class="block">{cloud.why}</span>{/if}
					{#if cloud.manage}<a
							class="underline"
							href={cloud.manage}
							target="_blank"
							rel="noreferrer noopener"
							data-testid="fleet-cloud-manage">Cloud policy on Fleetyard ↗</a
						>{/if}
				</p>
				{#if cloud.policy.capCents !== null}
					{@const pct = Math.min(
						100,
						cloud.policy.capCents ? (cloud.policy.spentCents / cloud.policy.capCents) * 100 : 100
					)}
					<div class="mt-3 max-w-md" data-testid="fleet-cloud-spend">
						<div class="flex justify-between gap-3 text-xs text-muted-foreground">
							<span>Launched for {fleet.name} this month</span><span class="tabular"
								>{dollars(cloud.policy.spentCents)} of {dollars(cloud.policy.capCents)}</span
							>
						</div>
						<div
							class="mt-1 h-1.5 overflow-hidden rounded-full bg-muted"
							role="meter"
							aria-label="Cloud spend this month"
							aria-valuemin={0}
							aria-valuemax={100}
							aria-valuenow={Math.round(pct)}
						>
							<div
								class="h-full rounded-full {pct >= 100
									? 'bg-danger'
									: pct >= 80
										? 'bg-gold'
										: 'bg-sea'}"
								style="width: {pct}%"
							></div>
						</div>
					</div>
				{/if}
				{#if cloud.machines.length}
					<div class="mt-3 grid gap-3 lg:grid-cols-2">
						{#each cloud.machines as m (m.id)}
							<CloudMachineCard {fleet} machine={m} {now} />
						{/each}
					</div>
				{:else}
					<p class="mt-3 text-sm text-muted-foreground">
						You have no cloud machine in {fleet.name}.
					</p>
				{/if}
				<p class="mt-3 text-xs text-muted-foreground">
					Only you see and change your cloud machines here. Firstmate can ask for one, but never
					starts one itself: each is approved with your passkey on Fleetyard.
				</p>
			{/if}
		</section>
	{/if}
{/if}
