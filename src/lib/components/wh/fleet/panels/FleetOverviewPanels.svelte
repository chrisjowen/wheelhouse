<script lang="ts">
	import {
		BookMarked,
		Laptop,
		ListChecks,
		Monitor,
		RadioTower,
		Server,
		ShipWheel
	} from '@lucide/svelte';
	import type { Snippet } from 'svelte';
	import { page } from '$app/state';
	import { inbox } from '$lib/client/inbox.svelte';
	import { currentFleet } from '$lib/client/live.svelte';
	import { mateName } from '$lib/client/matenames.svelte';
	import type { CloudView } from '$lib/cloud';
	import type { FleetFeatureView, FleetKnowledgeCard, FleetView } from '$lib/fleet';
	import { comingSoon } from '$lib/fleet';
	import {
		mateCounts,
		mateHref,
		mateStatus,
		mateWhere,
		pressingDecision,
		type PanelTone
	} from '$lib/fleetpanels';
	import type { InboxView } from '$lib/inbox';
	import { Button } from '$lib/components/ui/button';
	import FleetFacts from '$lib/components/wh/settings/FleetFacts.svelte';
	import FleetFeatures from '$lib/components/wh/settings/FleetFeatures.svelte';
	import FleetPanel from '$lib/components/wh/settings/FleetPanel.svelte';
	import MateMark from './MateMark.svelte';
	import NeedsYou from './NeedsYou.svelte';
	import PanelCounts from './PanelCounts.svelte';
	import PanelDetails from './PanelDetails.svelte';
	import PanelHead from './PanelHead.svelte';
	import PanelMap from './PanelMap.svelte';
	import PanelPill from './PanelPill.svelte';

	/**
	 * Fleet → Overview as panels (the `fleetPanels` flag): a map of what this ship
	 * reaches, the one question waiting on the captain, counts at a glance, short
	 * lists, and the fleet's details, what it allows and its gateways folded away.
	 * The page keeps the state and the actions; this only lays them out.
	 */
	let {
		view,
		remote,
		now,
		busy,
		gatewayName,
		remotesOff,
		knowledge,
		onact,
		onchange,
		notes,
		locked
	}: {
		view: FleetView;
		remote: CloudView | null;
		now: number;
		busy: string | null;
		gatewayName: string;
		remotesOff: FleetFeatureView | null;
		knowledge: FleetKnowledgeCard | null;
		onact: (action: string) => void;
		onchange: (v: FleetView) => void;
		notes: Snippet;
		locked: Snippet<[string, typeof RadioTower, string, FleetFeatureView, string]>;
	} = $props();

	const snapshot = $derived(currentFleet());
	const mates = $derived(snapshot?.secondMates ?? []);
	const counts = $derived(mateCounts(mates));
	const decision = $derived(
		pressingDecision(inbox.shown(now, page.data.inbox as InboxView | null).shown, now)
	);
	const remoteOn = $derived(!!remote && remote.enabled && remote.started && !!remote.device);
	const joined = $derived(view.state === 'joined');
	const allowed = $derived(view.features.filter((f) => f.on && !comingSoon(f.key)).length);
	const healthy = $derived(
		joined && !view.error && mates.every((m) => mateStatus(m).tone !== 'trouble')
	);

	const kicker = $derived(
		view.fleet
			? `Fleet · ${view.fleet.kind === 'personal' ? 'your own fleet' : view.fleet.name}`
			: 'Fleet'
	);
	const title = $derived(
		view.fleet?.kind === 'company'
			? { title: view.fleet.name, gold: 'fleet' }
			: view.fleet
				? { title: 'Your', gold: 'fleet' }
				: { title: 'This', gold: 'ship' }
	);
	const sub = $derived(
		view.fleet
			? `${view.fleet.kind === 'personal' ? 'Personal fleet' : 'Company fleet'} · ${
					view.fleet.role ? `${view.fleet.role[0].toUpperCase()}${view.fleet.role.slice(1)} ` : ''
				}${view.fleet.person}`
			: null
	);

	const SHOWN = 4;
	const branches = $derived.by(() => {
		const list: { label: string; sub: string; tone: PanelTone; href?: string }[] = mates
			.slice(0, SHOWN)
			.map((m) => {
				const s = mateStatus(m);
				return { label: mateName(m.id), sub: m.stateLabel, tone: s.tone, href: mateHref(m.id) };
			});
		if (mates.length > SHOWN)
			list.push({
				label: `${mates.length - SHOWN} more`,
				sub: 'Second mates',
				tone: 'idle',
				href: '/second-mates'
			});
		if (!list.length && view.fleet)
			for (const t of view.fleet.teams.slice(0, SHOWN))
				list.push({ label: t.name, sub: 'Team', tone: 'ok', href: '/fleet/knowledge' });
		return list;
	});
</script>

<PanelHead {kicker} title={title.title} gold={title.gold} {sub} testid="fleet-title">
	{#snippet aside()}
		{#if joined}
			<PanelPill
				tone={healthy ? 'ok' : 'trouble'}
				text={healthy ? 'All connected' : 'Something needs a look'}
				testid="fleet-health"
			/>
		{/if}
		<Button
			variant="outline"
			size="sm"
			disabled={busy !== null}
			onclick={() => onact('check')}
			data-testid="fleet-check">{busy === 'check' ? 'Checking…' : 'Check now'}</Button
		>
	{/snippet}
</PanelHead>

{@render notes()}

{#if decision}
	<div class="mt-6"><NeedsYou card={decision} /></div>
{/if}

<div class="mt-6">
	<PanelMap
		label="What this ship reaches"
		off={!joined}
		chain={[
			{ label: 'This ship', sub: view.ship?.name ?? null, icon: Laptop },
			{ label: gatewayName, sub: 'Gateway', icon: ShipWheel, faint: !joined }
		]}
		{branches}
	/>
</div>

<div class="mt-8 grid gap-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
	<div class="min-w-0">
		<div class="flex items-baseline justify-between gap-3">
			<h2 class="section-label flex-1">Second mates</h2>
			{#if mates.length}<a
					class="text-sm font-medium text-gold hover:underline"
					href="/second-mates">See all {mates.length} →</a
				>{/if}
		</div>
		{#if mates.length}
			<ul
				class="mt-3 divide-y divide-hair rounded-lg border bg-card"
				data-testid="fleet-card-mates"
			>
				{#each mates.slice(0, SHOWN) as m (m.id)}
					{@const s = mateStatus(m)}
					<li>
						<a class="flex items-center gap-3 px-4 py-3 hover:bg-muted/30" href={mateHref(m.id)}>
							<span class="flex min-w-0 flex-1 items-center gap-3">
								<MateMark id={m.id} size="sm" />
							</span>
							<span class="hidden text-xs text-muted-foreground 2xl:inline">{mateWhere(m)}</span>
							<PanelPill tone={s.tone} text={s.text} />
							<span class="w-16 text-right text-xs text-muted-foreground tabular-nums">
								{m.inFlight.length
									? `${m.inFlight.length} ${m.inFlight.length === 1 ? 'task' : 'tasks'}`
									: 'Idle'}
							</span>
						</a>
					</li>
				{/each}
			</ul>
		{:else}
			<a
				class="mt-3 block rounded-lg border border-dashed bg-card px-4 py-3 text-sm text-muted-foreground hover:bg-muted/40"
				href="/fleet/mates"
				data-testid="fleet-card-mates"
				data-soon="true"
				>No second mates yet. Coming soon: a Firstmate on a cloud machine that works while this
				computer sleeps.</a
			>
		{/if}
	</div>

	<div class="min-w-0">
		<h2 class="section-label">At a glance</h2>
		<div class="mt-3 rounded-lg border bg-card">
			<PanelCounts
				testid="fleet-counts"
				items={[
					{ n: counts.inFlight, label: 'In progress' },
					{ n: counts.queued, label: 'Queued' },
					{ n: counts.needsYou, label: 'Needs you', need: true }
				]}
			/>
		</div>

		<div class="mt-8 flex items-baseline justify-between gap-3">
			<h2 class="section-label flex-1">Remote access</h2>
			{#if remote && !remotesOff}<a
					class="text-sm font-medium text-gold hover:underline"
					href="/fleet?tab=remote">Manage →</a
				>{/if}
		</div>
		<div class="mt-3">
			{#if remotesOff}
				{@render locked(
					'/fleet?tab=remote',
					RadioTower,
					'Remote access',
					remotesOff,
					'fleet-card-remotes'
				)}
			{:else if remote}
				<a
					class="flex items-center gap-3 rounded-lg border bg-card px-4 py-3 hover:bg-muted/30"
					href="/fleet?tab=remote"
					data-testid="fleet-card-remotes"
					data-on={remoteOn ? 'true' : 'false'}
				>
					<span
						class="size-2 shrink-0 rounded-full {remoteOn && remote.state === 'online'
							? 'bg-success'
							: remoteOn
								? 'bg-warning'
								: 'bg-muted-foreground'}"
						aria-hidden="true"
					></span>
					<span class="min-w-0 flex-1">
						<span class="block text-sm"
							><span class="font-medium">{remoteOn ? 'On' : 'Off'}</span>
							<span class="text-muted-foreground"
								>· {remoteOn
									? `through ${gatewayName}`
									: 'start it to open this ship from anywhere'}</span
							></span
						>
						<span class="block text-xs text-muted-foreground">
							{remoteOn
								? remote.state === 'online'
									? `${remote.sessions.length} ${remote.sessions.length === 1 ? 'session' : 'sessions'} seen`
									: 'Connecting'
								: 'Stopped'}
						</span>
					</span>
				</a>
			{:else}
				<p class="rounded-lg border bg-card px-4 py-3 text-sm text-muted-foreground">
					Remote access is managed where this page came from.
				</p>
			{/if}
		</div>

		{#if knowledge}
			<h2 class="section-label mt-8">
				{view.fleet?.teams.length === 1 ? view.fleet.teams[0].name : 'Your team'}
			</h2>
			<div class="mt-3">
				{#if knowledge.off}
					{@render locked(
						'/fleet/knowledge',
						BookMarked,
						'Knowledge',
						knowledge.off,
						'fleet-card-knowledge'
					)}
				{:else}
					<a
						class="flex items-center gap-3 rounded-lg border bg-card px-4 py-3 hover:bg-muted/30"
						href="/fleet/knowledge"
						data-testid="fleet-card-knowledge"
					>
						<BookMarked class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
						<span class="min-w-0 flex-1">
							<span class="block text-sm font-medium">Knowledge</span>
							<span class="block text-xs text-muted-foreground"
								>The team’s dev portal: its services and APIs, and how each touches you.</span
							>
						</span>
						<span class="text-muted-foreground" aria-hidden="true">›</span>
					</a>
				{/if}
			</div>
		{/if}

		{#if joined}
			<PanelDetails
				summary="What this ship may use"
				hint={`${allowed} on`}
				icon={ListChecks}
				testid="fleet-details-features"
			>
				<FleetFeatures {view} />
			</PanelDetails>
		{/if}
		<PanelDetails summary="Technical details" icon={Monitor} testid="fleet-details-facts">
			<FleetFacts {view} {now} />
		</PanelDetails>
		<PanelDetails
			summary="Gateways and leaving"
			hint={gatewayName}
			icon={Server}
			testid="fleet-details-gateways"
		>
			<FleetPanel {view} {onchange} />
		</PanelDetails>
	</div>
</div>
