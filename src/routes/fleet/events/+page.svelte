<script lang="ts">
	import ComingSoon from '$lib/components/wh/fleet/ComingSoon.svelte';

	/** Fleet → Events: reminders and information for Firstmate, coming soon (lib/fleet.ts). */
</script>

<svelte:head><title>Events · Fleet · Wheelhouse</title></svelte:head>

<p class="mono-label">Fleet · Events</p>
<h1 class="mt-2 text-2xl">Events</h1>
<p class="mt-2 max-w-prose text-sm text-muted-foreground">
	Reminders and information for Firstmate, under your rules.
</p>
<ComingSoon title="Events" testid="fleet-events-coming-soon">
	Reminders, sources and the rules for what reaches Firstmate arrive in a coming release.
</ComingSoon>
