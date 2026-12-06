<script lang="ts">
	import { BookMarked, BookOpen, Laptop, Lock } from '@lucide/svelte';
	import { invalidate } from '$app/navigation';
	import { page } from '$app/state';
	import { fleetPanelsOn } from '$lib/fleetpanels';
	import PanelMap from '$lib/components/wh/fleet/panels/PanelMap.svelte';
	import { poll } from '$lib/console';
	import type { FleetFeatureView } from '$lib/fleet';
	import type { KnowledgeSetupView } from '$lib/knowledge';
	import { portalHref, type PortalResult, type PortalTeam } from '$lib/portal';
	import KnowledgeConnection from '$lib/components/wh/knowledge/KnowledgeConnection.svelte';
	import SetupChecklist from '$lib/components/wh/knowledge/SetupChecklist.svelte';
	import UsageCounts from '$lib/components/wh/knowledge/UsageCounts.svelte';

	/**
	 * Fleet → Knowledge: the team this ship works for and whether its knowledge is working.
	 * One next step in amber while the guided setup has one; the setup as a checklist; the
	 * teams this ship is on, each with its dev portal; whether crews use it (the last week's
	 * searches, answers and facts filed); and the connection, folded away.
	 */
	let { data } = $props();
	const setup = $derived(data.knowledge as KnowledgeSetupView | null);
	const result = $derived(data.teams as PortalResult<PortalTeam[]> | null);
	const filingOff = $derived(data.filingOff as FleetFeatureView | null);
	let now = $state(Date.now());

	const done = $derived(setup?.steps.filter((s) => s.state === 'done').length ?? 0);
	const next = $derived(setup?.steps.find((s) => s.state === 'todo') ?? null);
	const blocked = $derived(setup?.steps.find((s) => s.state === 'blocked') ?? null);
	const portalTeams = $derived(result?.ok ? result.value : []);
	const usageOf = (slug: string) => setup?.usage.teams[slug];
	// The team this ship works for, else the first with a dev portal: its knowledge, one click away.
	const home = $derived(
		portalTeams.find((t) => t.docket === 'ready' && t.slug === setup?.team?.slug) ??
			portalTeams.find((t) => t.docket === 'ready') ??
			null
	);
	// Fleet panels (experimental): the teams this ship reads, as a map above the setup.
	const panels = $derived(fleetPanelsOn(page.data));

	// Twice a minute while the page is shown: a team given or taken away, or a crew's search, shows by itself.
	$effect(() =>
		poll({
			load: async () => {
				now = Date.now();
				await invalidate('wh:knowledge');
				return null;
			},
			intervalMs: 30_000,
			immediate: false,
			onresult: () => {},
			onerror: () => {},
			doc: document
		})
	);
</script>

<svelte:head><title>Knowledge · Fleet · Wheelhouse</title></svelte:head>

<div class="flex flex-wrap items-end justify-between gap-3">
	<div class="min-w-0">
		<p class="mono-label">Fleet · Knowledge</p>
		<h1 class="mt-2 text-[2.1rem] leading-tight" data-testid="knowledge-title">
			Team <em class="text-gold">knowledge</em>
		</h1>
		<p class="mt-1 max-w-prose text-sm text-muted-foreground">
			What your crews know about the team’s systems before they read a line of code, and what they
			file back as they work: each fact with its evidence.
		</p>
	</div>
	{#if home}
		<a
			class="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-gold px-3.5 py-2 text-sm font-semibold text-background hover:opacity-90"
			href={portalHref(home.slug)}
			data-testid="knowledge-open">Open {home.name}’s knowledge →</a
		>
	{/if}
	{#if setup}
		<span
			class={[
				'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs',
				done === setup.steps.length
					? 'border-success/35 bg-success/10 text-success'
					: 'border-gold/55 bg-gold/10 text-gold'
			]}
			data-testid="knowledge-progress"
			><span
				class="size-1.5 rounded-full {done === setup.steps.length ? 'bg-success' : 'bg-gold'}"
				aria-hidden="true"
			></span>{done === setup.steps.length
				? 'Set up'
				: `Set up · ${done} of ${setup.steps.length} done`}</span
		>
	{/if}
</div>

{#if setup}
	{#if next}
		<section
			class="mt-6 flex flex-col gap-3 rounded-lg border border-gold/60 bg-gold/8 px-4 py-4 sm:flex-row sm:items-center sm:gap-4 sm:px-5"
			aria-label="Next step"
			data-testid="knowledge-next"
		>
			<span
				class="grid size-10 shrink-0 place-items-center rounded-lg border border-gold/55 text-gold"
				aria-hidden="true"><BookOpen class="size-5" /></span
			>
			<div class="min-w-0 flex-1">
				<p class="mono-label text-gold">Next step{setup.team ? ` · ${setup.team.name}` : ''}</p>
				<p class="mt-1 font-medium">{next.title}</p>
				<p class="text-sm text-muted-foreground">{next.detail}</p>
			</div>
			<a
				class="inline-flex shrink-0 items-center justify-center rounded-md bg-gold px-3.5 py-2 text-sm font-semibold text-background hover:opacity-90"
				href="/fleet/knowledge/setup?step={next.step}"
				data-testid="knowledge-next-open">Continue setup →</a
			>
		</section>
	{:else if blocked}
		<section
			class="mt-6 flex items-start gap-3 rounded-lg border border-dashed bg-card px-4 py-4 sm:px-5"
			data-testid="knowledge-blocked"
		>
			<Lock class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
			<div>
				<p class="font-medium">{blocked.title}</p>
				<p class="text-sm text-muted-foreground">{blocked.detail}</p>
			</div>
		</section>
	{/if}

	<div class="mt-6 grid items-start gap-7 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
		<div class="min-w-0">
			{#if panels && portalTeams.length}
				<div class="mb-6">
					<PanelMap
						label="The teams’ knowledge this ship reads"
						chain={[
							{ label: 'This ship', sub: 'Your crews read it', icon: Laptop },
							{ label: 'Knowledge', sub: 'Through the gateway', icon: BookMarked }
						]}
						branches={portalTeams.slice(0, 5).map((t) => ({
							label: t.name,
							sub:
								setup.team?.slug === t.slug
									? 'Works for'
									: t.docket === 'ready'
										? 'Dev portal'
										: 'No dev portal yet',
							tone:
								setup.team?.slug === t.slug
									? ('need' as const)
									: t.docket === 'ready'
										? ('ok' as const)
										: ('idle' as const),
							href: t.docket === 'ready' ? portalHref(t.slug) : undefined
						}))}
						testid="portal-teams-map"
					/>
				</div>
			{/if}
			<div class="mb-3 flex items-baseline justify-between gap-3">
				<h2 class="text-base font-medium">
					{setup.team
						? `Getting ${setup.team.name}’s knowledge working`
						: 'Getting team knowledge working'}
				</h2>
				<a class="text-sm text-gold hover:underline" href="/fleet/knowledge/setup">Open setup →</a>
			</div>
			<SetupChecklist steps={setup.steps} />
			{#if filingOff}
				<p class="mt-3 text-xs text-muted-foreground" data-testid="knowledge-filing-off">
					Your crews read the team’s knowledge but don’t file into it: {filingOff.note ??
						'switched off.'}
				</p>
			{/if}
		</div>

		<div class="min-w-0">
			<div class="mb-3 flex items-baseline justify-between gap-3">
				<h2 class="text-base font-medium">Your teams</h2>
				{#if result?.ok}<span class="text-xs text-muted-foreground"
						>{portalTeams.length} · from your gateway</span
					>{/if}
			</div>
			{#if !result}
				<!-- The layout says why. -->
			{:else if !result.ok}
				<p class="max-w-prose text-sm" role="alert" data-testid="portal-error">{result.message}</p>
			{:else if !portalTeams.length}
				<p class="max-w-prose text-sm text-muted-foreground">
					You’re in a fleet, but on no team with a dev portal yet.
				</p>
			{:else}
				<ul class="divide-y divide-hair rounded-lg border bg-card" data-testid="portal-teams">
					{#each portalTeams as t (t.slug)}
						{@const u = usageOf(t.slug)}
						{@const works = setup.team?.slug === t.slug}
						<li class="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm">
							<div class="min-w-0 flex-1">
								{#if t.docket === 'ready'}
									<a
										class="font-medium underline-offset-2 hover:underline"
										href={portalHref(t.slug)}>{t.name}</a
									>
								{:else}
									<span class="font-medium">{t.name}</span>
									<span class="text-xs text-muted-foreground">no dev portal yet</span>
								{/if}
								<span class="text-xs text-muted-foreground"
									>· {t.access === 'viewer' ? 'reading as a Viewer' : t.access}</span
								>
								<p class="mt-0.5 text-xs text-muted-foreground">
									{u ? `${u.searches} searches · ${u.filed} filed this week` : 'Not used this week'}
								</p>
							</div>
							{#if works}<span
									class="inline-flex items-center gap-1.5 rounded-full border border-gold/55 bg-gold/10 px-2.5 py-0.5 text-xs text-gold"
									data-testid="works-for">Works for</span
								>{/if}
						</li>
					{/each}
				</ul>
				<p class="mt-2 text-xs text-muted-foreground">
					Crews search every team you’re on. What they learn is filed to the team this ship works
					for, shown in the top bar.
				</p>
			{/if}

			<h2 class="mt-7 mb-3 text-base font-medium">Is it being used?</h2>
			<UsageCounts usage={setup.usage} {now} />

			<KnowledgeConnection view={setup.view} {now} open={setup.view.state !== 'connected'} />
		</div>
	</div>
{/if}
