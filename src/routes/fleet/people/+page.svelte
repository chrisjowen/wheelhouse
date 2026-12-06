<script lang="ts">
	import { Laptop, ListChecks, Mail, Settings2 } from '@lucide/svelte';
	import {
		accessRemoved,
		roleWord,
		type FleetPeople,
		type FleetsResult,
		type FleetsView
	} from '$lib/fleets';
	import { sinceText } from '$lib/fleetpanels';
	import PanelHead from '$lib/components/wh/fleet/panels/PanelHead.svelte';
	import PanelPill from '$lib/components/wh/fleet/panels/PanelPill.svelte';
	import AccessRemoved from '$lib/components/wh/fleet/journey/AccessRemoved.svelte';
	import FleetSwitch from '$lib/components/wh/fleet/journey/FleetSwitch.svelte';
	import NoFleet from '$lib/components/wh/fleet/journey/NoFleet.svelte';
	import PersonFace from '$lib/components/wh/fleet/journey/PersonFace.svelte';

	/**
	 * Fleet → People: everyone in the fleet the captain is looking at, whether they're on,
	 * their machines and the tasks those have moving; and for owners and admins, who is
	 * waiting to join. Inviting people and changing roles are on Fleetyard, linked here.
	 */
	let { data } = $props();
	const fleets = $derived(data.fleets as FleetsView);
	const people = $derived(data.people as FleetsResult<FleetPeople> | null);
	const now = Date.now();
	const manage = $derived(
		(people?.ok ? people.value.manage : null) ??
			(fleets.current?.manage ? `${fleets.current.manage}/people` : null)
	);
	const folk = $derived(
		people?.ok
			? [...people.value.people].sort(
					(a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name)
				)
			: []
	);
</script>

<svelte:head><title>People · Fleet · Wheelhouse</title></svelte:head>

{#if !fleets.current || !fleets.list}
	<NoFleet {fleets} title="People" />
{:else}
	<PanelHead
		kicker="Fleet · {fleets.current.name}"
		title="People"
		sub="Who is in the fleet, and whether they’re on. Invites and roles are kept on Fleetyard."
		testid="fleet-title"
	>
		{#snippet aside()}
			{#if manage}<a
					class="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-muted/60"
					href={manage}
					target="_blank"
					rel="noreferrer noopener"
					data-testid="fleet-people-manage"
					><Settings2 class="size-4" aria-hidden="true" />Invite & roles on Fleetyard ↗</a
				>{/if}
		{/snippet}
	</PanelHead>

	<FleetSwitch fleets={fleets.list.fleets} current={fleets.current} />
	{#if accessRemoved(fleets.current)}<AccessRemoved
			fleet={fleets.current}
			shipId={fleets.list.ship.id}
		/>{/if}

	{#if people && !people.ok}
		<p class="mt-6 text-sm text-danger" role="alert">{people.message}</p>
	{:else}
		<ul class="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="fleet-people">
			{#each folk as p (p.id)}
				<li
					class="flex items-start gap-3 rounded-lg border bg-card px-4 py-4"
					data-testid="fleet-person"
				>
					<PersonFace person={p} />
					<div class="min-w-0 flex-1">
						<p class="flex flex-wrap items-center gap-x-2">
							<span class="truncate font-medium">{p.name}</span>
							{#if p.login}<span class="text-xs text-muted-foreground">@{p.login}</span>{/if}
						</p>
						<div class="mt-1.5 flex flex-wrap items-center gap-2">
							<PanelPill tone={p.online ? 'ok' : 'idle'} text={p.online ? 'On now' : 'Away'} />
							<span
								class="rounded-full border border-hair px-2 py-0.5 text-xs text-muted-foreground"
								>{roleWord(p.role)}</span
							>
						</div>
						<p class="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
							<span class="inline-flex items-center gap-1"
								><Laptop class="size-3.5" aria-hidden="true" />{p.machines}
								{p.machines === 1 ? 'machine' : 'machines'}</span
							>
							<span class="inline-flex items-center gap-1"
								><ListChecks class="size-3.5" aria-hidden="true" />{p.tasks}
								{p.tasks === 1 ? 'task' : 'tasks'} moving</span
							>
							{#if p.joinedAt}<span>joined {sinceText(p.joinedAt, now)}</span>{/if}
						</p>
					</div>
				</li>
			{/each}
		</ul>

		{#if people?.ok && people.value.waiting}
			<section
				class="mt-8"
				aria-labelledby="fleet-waiting-join-title"
				data-testid="fleet-people-waiting"
			>
				<h2 id="fleet-waiting-join-title" class="section-label">Waiting to join</h2>
				{#if people.value.waiting.length}
					<ul class="mt-3 divide-y divide-hair rounded-lg border bg-card text-sm">
						{#each people.value.waiting as w (w.id)}
							<li class="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
								<Mail class="size-4 text-muted-foreground" aria-hidden="true" />
								<span class="min-w-0 flex-1 truncate"
									>{w.address ?? (w.kind === 'link' ? 'Anyone with the link' : 'An invite')}</span
								>
								<span class="text-xs text-muted-foreground"
									>{roleWord(w.role)}{#if w.createdAt}
										· sent {sinceText(w.createdAt, now)}{/if}</span
								>
							</li>
						{/each}
					</ul>
				{:else}
					<p class="mt-3 text-sm text-muted-foreground">Nobody is waiting to join.</p>
				{/if}
				<p class="mt-2 text-xs text-muted-foreground">
					Only owners and admins see this. The links themselves stay on Fleetyard.
				</p>
			</section>
		{/if}
	{/if}
{/if}
