<script lang="ts">
	import { ArrowUpRight } from '@lucide/svelte';
	import { hhmm, type TvState } from '$lib/tv';

	/** The fleet's events only: who landed, shared, joined. Talking with the fleet stays in the full Wheelhouse. */
	let { view, full }: { view: TvState; full: string } = $props();

	const HUES = ['#e8b04a', '#3cc6a8', '#5b9bff', '#f08a6c', '#c7a6ff', '#8fd16a'];
</script>

<section class="screen" aria-label="Fleet">
	<header class="hdr">
		<div class="bar">
			<span class="caps">Fleet{view.fleet.name ? ` · ${view.fleet.name}` : ''}</span>
			<div class="end">
				<a class="pill icon" href={full} data-sveltekit-reload aria-label="Full Wheelhouse"
					><ArrowUpRight size={15} aria-hidden="true" /></a
				>
			</div>
		</div>
		<h1>The <em>fleet</em></h1>
	</header>
	{#if !view.fleet.on}
		<p class="empty">{view.fleet.note ?? 'Fleet is off on this Wheelhouse.'}</p>
	{:else}
		{#if view.fleet.note}<p class="empty">{view.fleet.note}</p>{/if}
		<div style="margin-top:12px">
			{#each view.fleet.events as e (e.id)}
				<div class="fev">
					<span class="w">{hhmm(e.at)}</span>
					<span class="av" style="background:{HUES[e.hue]}">{e.who.slice(0, 1).toUpperCase()}</span>
					<div class="b">
						{e.text}{#if e.more}<small>{e.more}</small>{/if}
					</div>
				</div>
			{:else}
				<p class="empty">No fleet events yet.</p>
			{/each}
		</div>
	{/if}
	<div class="foot">
		Talking with the fleet stays in the full Wheelhouse.<br />
		<a href={full} data-sveltekit-reload>Open Fleet <ArrowUpRight size={14} aria-hidden="true" /></a
		>
	</div>
</section>
