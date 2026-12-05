<script lang="ts">
	import { portalHref, type PortalResult, type PortalTeam } from '$lib/portal';
	import PortalAbout from '$lib/components/wh/portal/PortalAbout.svelte';
	import { BookMarked, Info, Laptop } from '@lucide/svelte';
	import { page } from '$app/state';
	import { fleetPanelsOn } from '$lib/fleetpanels';
	import PanelDetails from '$lib/components/wh/fleet/panels/PanelDetails.svelte';
	import PanelHead from '$lib/components/wh/fleet/panels/PanelHead.svelte';
	import PanelMap from '$lib/components/wh/fleet/panels/PanelMap.svelte';
	import PanelPill from '$lib/components/wh/fleet/panels/PanelPill.svelte';

	/** The captain's teams with a dev portal, when there is more than one (or none). */
	let { data } = $props();
	const result = $derived(data.teams as PortalResult<PortalTeam[]> | null);
	const panels = $derived(fleetPanelsOn(page.data));
	const teams = $derived(result?.ok ? result.value : []);
</script>

<svelte:head><title>Knowledge · Fleet · Wheelhouse</title></svelte:head>

{#if panels}
	<div class="mt-6">
		<PanelHead
			kicker="Fleet · Knowledge"
			title="Your teams’"
			gold="dev portals"
			sub="Each service and API your teams run, with every fact and where it was seen."
		/>
	</div>
	{#if result && !result.ok}
		<p class="mt-4 max-w-prose text-sm" role="alert" data-testid="portal-error">{result.message}</p>
	{:else if result && !teams.length}
		<p class="mt-4 max-w-prose text-sm text-muted-foreground">
			You’re in a fleet, but on no team with a dev portal yet.
		</p>
	{:else if result}
		<div class="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
			<div class="min-w-0">
				<PanelMap
					label="The dev portals this ship reads"
					chain={[
						{ label: 'This ship', sub: 'Your crews read it', icon: Laptop },
						{ label: 'Knowledge', sub: 'Through the gateway', icon: BookMarked }
					]}
					branches={teams.slice(0, 5).map((t) => ({
						label: t.name,
						sub: t.docket === 'ready' ? 'Dev portal' : 'No dev portal yet',
						tone: t.docket === 'ready' ? ('ok' as const) : ('idle' as const),
						href: t.docket === 'ready' ? portalHref(t.slug) : undefined
					}))}
					testid="portal-teams-map"
				/>
			</div>
			<div class="min-w-0">
				<h2 class="section-label">Teams</h2>
				<ul class="mt-3 divide-y divide-hair rounded-lg border bg-card" data-testid="portal-teams">
					{#each teams as t (t.slug)}
						<li>
							<svelte:element
								this={t.docket === 'ready' ? 'a' : 'div'}
								href={t.docket === 'ready' ? portalHref(t.slug) : undefined}
								class="flex items-center gap-3 px-4 py-3 text-sm {t.docket === 'ready'
									? 'hover:bg-muted/30'
									: ''}"
							>
								<span class="min-w-0 flex-1">
									<span class="block font-medium">{t.name}</span>
									{#if t.access === 'viewer'}<span class="block text-xs text-muted-foreground"
											>Reading as a Viewer</span
										>{/if}
								</span>
								<PanelPill
									tone={t.docket === 'ready' ? 'ok' : 'idle'}
									text={t.docket === 'ready' ? 'Ready' : 'No dev portal yet'}
								/>
							</svelte:element>
						</li>
					{/each}
				</ul>
				<PanelDetails summary="About the dev portal" icon={Info} testid="portal-about">
					<PortalAbout what="each service and API" />
				</PanelDetails>
			</div>
		</div>
	{/if}
{:else}
	<p class="mono-label mt-6">Fleet · Knowledge</p>
	<h1 class="mt-2 text-2xl">Your teams’ dev portals</h1>
	<div class="mt-4"><PortalAbout what="each service and API" /></div>
	{#if !result}
		<!-- The layout says why. -->
	{:else if !result.ok}
		<p class="mt-4 max-w-prose text-sm" role="alert" data-testid="portal-error">
			{result.message}
		</p>
	{:else if !result.value.length}
		<p class="mt-4 max-w-prose text-sm text-muted-foreground">
			You’re in a fleet, but on no team with a dev portal yet.
		</p>
	{:else}
		<ul class="mt-5 divide-y divide-hair rounded-lg border bg-card" data-testid="portal-teams">
			{#each result.value as t (t.slug)}
				<li class="flex flex-wrap items-baseline gap-x-2 px-4 py-3 text-sm">
					{#if t.docket === 'ready'}
						<a class="font-medium underline-offset-2 hover:underline" href={portalHref(t.slug)}
							>{t.name}</a
						>
					{:else}
						<span class="font-medium">{t.name}</span>
						<span class="text-xs text-muted-foreground">no dev portal yet</span>
					{/if}
					{#if t.access === 'viewer'}<span class="text-xs text-muted-foreground"
							>reading as a Viewer</span
						>{/if}
				</li>
			{/each}
		</ul>
	{/if}
{/if}
