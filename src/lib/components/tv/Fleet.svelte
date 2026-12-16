<script lang="ts">
	import { hhmm, type TvState } from '$lib/tv';

	/** The fleet's events only: who landed, shared, asked or joined. Chat stays on laptop and phone. */
	let { fleet, now }: { fleet: TvState['fleet']; now: number } = $props();
	const last = $derived(fleet.events[0]);
</script>

<section class="screen">
	<div class="head">
		<h1>
			Fleet{#if fleet.name}
				· <em>{fleet.name}</em>{/if}
		</h1>
		<p class="sub">Events only. Chat with the fleet stays on your laptop and phone.</p>
	</div>
	<div class="thread" data-scroll="y" data-pad="60">
		{#each fleet.events as e (e.id)}
			<div class="ev" data-f>
				<div class="when">{hhmm(e.at)}</div>
				<div class="av hue-{e.hue}">{e.who.slice(0, 1).toUpperCase()}</div>
				<div class="body">
					{e.text}{#if e.more}<small>{e.more}</small>{/if}
				</div>
			</div>
		{:else}
			<p class="empty">
				{fleet.on ? 'No fleet events yet.' : (fleet.note ?? 'Fleet is off on this Wheelhouse.')}
			</p>
		{/each}
	</div>
	<div class="foot">
		<span class="note">
			{fleet.events.length} recent event{fleet.events.length === 1 ? '' : 's'}{#if last}
				· last {Math.max(1, Math.round((now - last.at) / 60_000))} minutes ago{/if}
		</span>
	</div>
</section>
