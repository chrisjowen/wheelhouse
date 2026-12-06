<script lang="ts">
	import { ArrowRight, BookMarked, Lock, Settings2 } from '@lucide/svelte';
	import type { FleetKnowledgeCard, FleetView } from '$lib/fleet';
	import {
		accessRemoved,
		roleWord,
		shipFleets,
		type FleetMachines,
		type FleetPeople,
		type FleetsResult,
		type FleetsView
	} from '$lib/fleets';
	import { Button } from '$lib/components/ui/button';
	import FleetFacts from '$lib/components/wh/settings/FleetFacts.svelte';
	import FleetFeatures from '$lib/components/wh/settings/FleetFeatures.svelte';
	import FleetPanel from '$lib/components/wh/settings/FleetPanel.svelte';
	import PanelCounts from '../panels/PanelCounts.svelte';
	import PanelDetails from '../panels/PanelDetails.svelte';
	import PanelHead from '../panels/PanelHead.svelte';
	import AccessRemoved from './AccessRemoved.svelte';
	import FleetSwitch from './FleetSwitch.svelte';
	import MachineCard from './MachineCard.svelte';
	import PersonFace from './PersonFace.svelte';

	/**
	 * Fleet → Overview for the fleet the captain is looking at: its people as faces, its
	 * Firstmates and machines, the team's knowledge, and the counts across them, from
	 * Fleetyard through this Mac's pairing. Connection details are folded away at the end.
	 */
	let {
		fleets,
		people,
		machines,
		view,
		knowledge,
		now,
		busy,
		onact,
		onchange
	}: {
		fleets: FleetsView;
		people: FleetsResult<FleetPeople> | null;
		machines: FleetsResult<FleetMachines> | null;
		view: FleetView;
		knowledge: FleetKnowledgeCard | null;
		now: number;
		busy: string | null;
		onact: (action: string) => void;
		onchange: (v: FleetView) => void;
	} = $props();

	const fleet = $derived(fleets.current!);
	const list = $derived(fleets.list!);
	const removed = $derived(accessRemoved(fleet));
	const folk = $derived(people?.ok ? people.value.people : []);
	const kit = $derived(machines?.ok ? machines.value.machines : []);
	const on = $derived(folk.filter((p) => p.online).length);
	const live = $derived(kit.filter((m) => m.status.tone !== 'off').length);
	const tasks = $derived(kit.reduce((n, m) => n + (m.status.tasks ?? 0), 0));
	const waiting = $derived(people?.ok ? people.value.waiting : null);
	const counts = $derived([
		{ n: folk.length ? `${on}/${folk.length}` : '—', label: 'People on now' },
		{ n: kit.length ? `${live}/${kit.length}` : '—', label: 'Machines online' },
		{ n: tasks, label: 'Tasks moving' },
		...(waiting ? [{ n: waiting.length, label: 'Invites waiting', need: waiting.length > 0 }] : [])
	]);
	// Yours first, this Mac first of all, then the team's by whether they're on.
	const shown = $derived(
		[...kit]
			.sort(
				(a, b) =>
					Number(b.thisShip) - Number(a.thisShip) ||
					Number(b.yours) - Number(a.yours) ||
					Number(b.status.tone !== 'off') - Number(a.status.tone !== 'off')
			)
			.slice(0, 4)
	);
	const chips = $derived(shipFleets(list).map((f) => (f.kind === 'personal' ? 'Just me' : f.name)));
</script>

<PanelHead
	kicker="Fleet · {roleWord(fleet.role)}"
	title={fleet.kind === 'personal' ? 'Your own' : fleet.name}
	gold="fleet"
	sub={fleet.kind === 'personal'
		? 'Every machine of yours, and nobody else.'
		: `You’re ${fleet.role === 'owner' || fleet.role === 'admin' ? 'an' : 'a'} ${fleet.role} here. People, roles and invites are kept on Fleetyard.`}
	testid="fleet-title"
>
	{#snippet aside()}
		<div class="flex flex-wrap items-center gap-2">
			{#if fleet.manage}<a
					class="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-muted/60"
					href={fleet.manage}
					target="_blank"
					rel="noreferrer noopener"
					data-testid="fleet-manage"><Settings2 class="size-4" aria-hidden="true" />Fleetyard ↗</a
				>{/if}
			<Button
				variant="outline"
				size="sm"
				disabled={busy !== null}
				onclick={() => onact('check')}
				data-testid="fleet-check">{busy === 'check' ? 'Checking…' : 'Check now'}</Button
			>
		</div>
	{/snippet}
</PanelHead>

<FleetSwitch fleets={list.fleets} current={fleet} />

{#if removed}<AccessRemoved {fleet} shipId={list.ship.id} />{/if}

<div class="mt-6"><PanelCounts items={counts} testid="fleet-counts" /></div>

<div class="mt-6 grid gap-6 lg:grid-cols-2">
	<section aria-labelledby="fleet-people-title" data-testid="fleet-home-people">
		<div class="flex items-baseline justify-between gap-3">
			<h2 id="fleet-people-title" class="section-label">People</h2>
			<a class="inline-flex items-center gap-1 text-sm underline" href="/fleet/people"
				>All people<ArrowRight class="size-3.5" aria-hidden="true" /></a
			>
		</div>
		{#if people && !people.ok}
			<p class="mt-3 text-sm text-danger" role="alert">{people.message}</p>
		{:else if folk.length}
			<ul class="mt-3 grid gap-2 rounded-lg border bg-card px-4 py-3">
				{#each folk.slice(0, 6) as p (p.id)}
					<li class="flex items-center gap-3">
						<PersonFace person={p} size="sm" />
						<span class="min-w-0 flex-1">
							<span class="block truncate text-sm font-medium">{p.name}</span>
							<span class="block text-xs text-muted-foreground"
								>{roleWord(p.role)} · {p.online ? 'on now' : 'away'}{#if p.tasks}
									· {p.tasks} {p.tasks === 1 ? 'task' : 'tasks'} moving{/if}</span
							>
						</span>
					</li>
				{/each}
			</ul>
			{#if folk.length > 6}<p class="mt-2 text-xs text-muted-foreground">
					And {folk.length - 6} more.
				</p>{/if}
		{:else}
			<p class="mt-3 text-sm text-muted-foreground">Nobody here yet but you.</p>
		{/if}
	</section>

	<section aria-labelledby="fleet-machines-title" data-testid="fleet-home-machines">
		<div class="flex items-baseline justify-between gap-3">
			<h2 id="fleet-machines-title" class="section-label">Firstmates & machines</h2>
			<a class="inline-flex items-center gap-1 text-sm underline" href="/fleet/machines"
				>All machines<ArrowRight class="size-3.5" aria-hidden="true" /></a
			>
		</div>
		{#if machines && !machines.ok}
			<p class="mt-3 text-sm text-danger" role="alert">{machines.message}</p>
		{:else if shown.length}
			<div class="mt-3 grid gap-2">
				{#each shown as m (m.id)}
					<MachineCard machine={m} {now} chips={m.thisShip ? chips : []} />
				{/each}
			</div>
		{:else}
			<p class="mt-3 text-sm text-muted-foreground">No machines in this fleet yet.</p>
		{/if}
	</section>
</div>

{#if knowledge}
	<section class="mt-6" aria-labelledby="fleet-knowledge-title">
		<h2 id="fleet-knowledge-title" class="section-label">Team knowledge</h2>
		<a
			class={[
				'mt-3 flex items-start gap-3 rounded-lg border bg-card px-4 py-4 hover:bg-muted/40',
				knowledge.off && 'border-dashed'
			]}
			href={knowledge.href}
			data-testid="fleet-card-knowledge"
			data-locked={knowledge.off ? 'true' : undefined}
		>
			<BookMarked class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
			<span class="min-w-0 flex-1">
				<span class="block font-medium">Knowledge</span>
				<span class="block text-sm text-muted-foreground"
					>{knowledge.off
						? knowledge.off.note
						: 'The team’s services, APIs and how they connect, each fact with its evidence.'}</span
				>
			</span>
			{#if knowledge.off}<Lock
					class="size-3.5 text-muted-foreground"
					aria-label="Switched off"
				/>{/if}
		</a>
	</section>
{/if}

<p class="mt-6 text-sm text-muted-foreground">
	In another fleet too? <a class="underline" href="/fleet/start" data-testid="fleet-another"
		>Create or join another fleet</a
	>.
</p>

<div class="mt-6">
	<PanelDetails
		summary="Connection details"
		hint={view.fleet?.name ?? null}
		testid="fleet-details-connection"
	>
		<FleetFacts {view} {now} />
		{#if view.state === 'joined'}
			<div class="mt-4 rounded-lg border bg-card px-4 py-4"><FleetFeatures {view} /></div>
		{/if}
		<FleetPanel {view} {onchange} />
	</PanelDetails>
</div>
