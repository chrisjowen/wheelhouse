<script lang="ts">
	import type { FleetView } from '$lib/fleet';
	import type {
		FleetEntry,
		FleetMachines,
		FleetPeople,
		FleetsResult,
		FleetsView
	} from '$lib/fleets';
	import Members from '$lib/components/wh/fleet/members/Members.svelte';

	/**
	 * Fleet → Members: the people of the fleet the captain is looking at, their ships and what
	 * those report. Before this Mac is connected, or while it is in no team fleet, it says so
	 * and points to Membership.
	 */
	let { data } = $props();
	const view = $derived(data.membership as FleetView | null);
	const fleets = $derived(data.fleets as FleetsView);
	const fleet = $derived(data.fleet as FleetEntry | null);
	const people = $derived(data.people as FleetsResult<FleetPeople> | null);
	const machines = $derived(data.machines as FleetsResult<FleetMachines> | null);
	const connected = $derived(!!view && view.state !== 'not-joined' && fleets.paired);
	const host = (url: string) => URL.parse(url)?.host ?? url;
	const gateway = $derived(
		view
			? (view.gateways.find((g) => g.active)?.name ??
					(view.fleetyard ? 'Fleetyard' : host(view.gateway)))
			: 'the Gateway'
	);
	const teams = $derived((fleets.list?.fleets ?? []).filter((f) => f.kind === 'company'));
	const now = Date.now();
</script>

<svelte:head><title>Members · Fleet · Wheelhouse</title></svelte:head>

{#if fleet && people}
	{#if teams.length > 1}
		<nav
			class="mb-4 flex flex-wrap gap-2 text-[0.8rem]"
			aria-label="Fleets"
			data-testid="members-fleets"
		>
			{#each teams as f (f.id)}
				<a
					class="rounded-full border px-3 py-1 {f.slug === fleet.slug
						? 'border-gold/50 bg-gold/10 text-foreground'
						: 'text-muted-foreground hover:text-foreground'}"
					href="/fleet/members?fleet={encodeURIComponent(f.slug)}"
					aria-current={f.slug === fleet.slug ? 'page' : undefined}>{f.name}</a
				>
			{/each}
		</nav>
	{/if}
	<Members {fleet} {people} {machines} {gateway} fleetyard={view?.gateway ?? null} {now} />
{:else}
	<p class="mono-label flex gap-2">
		<a class="hover:text-foreground" href="/fleet">Fleet</a><span aria-hidden="true">›</span><span
			>Members</span
		>
	</p>
	<h1 class="mt-3 text-[2.5rem] leading-[1.05]">Your <em class="text-gold">crew</em></h1>
	<div
		class="mt-6 max-w-xl rounded-xl border border-dashed bg-card px-6 py-6 text-center"
		data-testid="members-empty"
	>
		{#if !connected}
			<p class="font-title text-2xl">Not connected <em class="text-gold">yet</em></p>
			<p class="mx-auto mt-2 max-w-sm text-[0.85rem] text-muted-foreground">
				Members shows the people in your fleets and their ships. Connect this Mac first.
			</p>
		{:else if fleets.error}
			<p class="font-title text-2xl">Fleets didn’t <em class="text-gold">answer</em></p>
			<p class="mx-auto mt-2 max-w-sm text-[0.85rem] text-danger" role="alert">{fleets.error}</p>
		{:else}
			<p class="font-title text-2xl">No fleets <em class="text-gold">yet</em></p>
			<p class="mx-auto mt-2 max-w-sm text-[0.85rem] text-muted-foreground">
				Create a fleet or join one, and its members and their ships show here.
			</p>
		{/if}
		<a class="mt-4 inline-block text-sm font-medium text-gold hover:underline" href="/fleet"
			>Open Fleet → Membership →</a
		>
	</div>
{/if}
