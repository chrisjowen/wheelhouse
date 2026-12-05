<script lang="ts">
	import { Bell, GitPullRequest, ScrollText } from '@lucide/svelte';
	import { page } from '$app/state';
	import { fleetPanelsOn } from '$lib/fleetpanels';
	import ComingSoon from '$lib/components/wh/fleet/ComingSoon.svelte';
	import PanelHead from '$lib/components/wh/fleet/panels/PanelHead.svelte';
	import PanelMap from '$lib/components/wh/fleet/panels/PanelMap.svelte';
	const panels = $derived(fleetPanelsOn(page.data));

	/** Fleet → Events: reminders and information for Firstmate, coming soon (lib/fleet.ts). */
</script>

<svelte:head><title>Events · Fleet · Wheelhouse</title></svelte:head>

{#if panels}
	<PanelHead
		kicker="Fleet · Events"
		title="Your"
		gold="events"
		sub="Reminders and information for Firstmate, under your rules."
	/>
	<div class="mt-6">
		<PanelMap
			label="How events will reach Firstmate"
			off
			chain={[
				{ label: 'Sources', sub: 'Repositories, calendars', icon: GitPullRequest, faint: true },
				{ label: 'Your rules', sub: 'What gets through', icon: ScrollText, faint: true },
				{ label: 'Firstmate', sub: 'Acts or tells you', icon: Bell }
			]}
			testid="events-map"
		/>
	</div>
	<ComingSoon title="Events" testid="fleet-events-coming-soon">
		Reminders, sources and the rules for what reaches Firstmate arrive in a coming release.
	</ComingSoon>
{:else}
	<p class="mono-label">Fleet · Events</p>
	<h1 class="mt-2 text-2xl">Events</h1>
	<p class="mt-2 max-w-prose text-sm text-muted-foreground">
		Reminders and information for Firstmate, under your rules.
	</p>
	<ComingSoon title="Events" testid="fleet-events-coming-soon">
		Reminders, sources and the rules for what reaches Firstmate arrive in a coming release.
	</ComingSoon>
{/if}
