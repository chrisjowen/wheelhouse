<script lang="ts">
	import { mateWhere } from '$lib/fleetpanels';
	import type { SecondMate } from '$lib/types';

	/** Where a second mate runs and how it was last read, as plain facts. */
	let { mate }: { mate: SecondMate } = $props();
	const host = $derived(
		[
			mate.health.host.cpu && `CPU ${mate.health.host.cpu}`,
			mate.health.host.memory && `memory ${mate.health.host.memory}`,
			mate.health.host.disk && `disk ${mate.health.host.disk}`
		]
			.filter(Boolean)
			.join(' · ')
	);
</script>

<dl
	class="grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-[10rem_minmax(0,1fr)]"
	data-mate-host={mate.id}
>
	<dt class="text-muted-foreground">Runs on</dt>
	<dd class="font-mono text-xs break-words">
		{mateWhere(mate)}{mate.host ? ` (${mate.host})` : ''}
	</dd>
	{#if mate.home}
		<dt class="text-muted-foreground">Home</dt>
		<dd class="font-mono text-xs break-all">{mate.home}</dd>
	{/if}
	<dt class="text-muted-foreground">Last read</dt>
	<dd class="text-xs">{mate.health.text}{mate.health.reason ? `: ${mate.health.reason}` : ''}</dd>
	<dt class="text-muted-foreground">Host</dt>
	<dd class="text-xs">{host || mate.health.hostNote || 'Not reported'}</dd>
	{#if mate.omitted.length}
		<dt class="text-muted-foreground">Left out</dt>
		<dd class="text-xs">{mate.omitted.join(', ')}</dd>
	{/if}
</dl>
