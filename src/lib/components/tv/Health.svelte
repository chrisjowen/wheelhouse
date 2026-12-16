<script lang="ts">
	import { hhmm, type TvState } from '$lib/tv';
	import Icon from './Icon.svelte';

	/** Health, read-only, in large type: what Soundings found and how Firstmate reads. */
	let { health, onvoice }: { health: TvState['health']; onvoice: () => void } = $props();
</script>

<section class="screen">
	<div class="head">
		<h1>Health</h1>
		<p class="sub">
			<span class="t-{health.tone === 'muted' ? 'muted' : health.tone}">{health.summary}</span> · Firstmate
			keeps the ship running and tells you here
		</p>
	</div>
	<div class="thread" data-scroll="y" data-pad="60">
		{#each health.lines as l, i (i)}
			<div class="msg" data-f>
				<div class="when">{l.at ? hhmm(l.at) : ''}</div>
				<div class="body">
					<span class="k t-{l.tone === 'muted' ? 'muted' : l.tone}">{l.label}</span
					>{l.text}{#if l.more}<small>{l.more}</small>{/if}
				</div>
			</div>
		{:else}
			<p class="empty">Nothing to report.</p>
		{/each}
	</div>
	<div class="foot">
		<button type="button" tabindex="-1" class="btn" data-f onclick={onvoice}
			><Icon name="mic" />Reply</button
		>
		<span class="note">Or press the mic button on your remote.</span>
	</div>
</section>
