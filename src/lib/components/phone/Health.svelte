<script lang="ts">
	import { ArrowUpRight } from '@lucide/svelte';
	import { hhmm, type TvState } from '$lib/tv';

	/** Health, read only: how Firstmate reads, and Soundings' findings, newest first. */
	let { view, full }: { view: TvState; full: string } = $props();
</script>

<section class="screen" aria-label="Health">
	<header class="hdr">
		<div class="bar">
			<span class="caps">Health</span>
			<div class="end">
				<a class="pill icon" href={full} data-sveltekit-reload aria-label="Full Wheelhouse"
					><ArrowUpRight size={15} aria-hidden="true" /></a
				>
			</div>
		</div>
		<h1 class="t-{view.health.tone}">{view.health.summary}</h1>
	</header>
	<div style="margin-top:12px">
		{#each view.health.lines as l, i (i)}
			<div class="msg">
				<span class="w">{l.at ? hhmm(l.at) : ''}</span>
				<div class="b">
					<span class="k t-{l.tone}">{l.label}</span>{l.text}
					{#if l.more}<small>{l.more}</small>{/if}
				</div>
			</div>
		{:else}
			<p class="empty">Nothing to report.</p>
		{/each}
	</div>
</section>
