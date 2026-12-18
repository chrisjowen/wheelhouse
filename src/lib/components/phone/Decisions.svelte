<script lang="ts">
	import { ArrowUpRight } from '@lucide/svelte';
	import { weightOf } from '$lib/phone';
	import type { TvDecision, TvState } from '$lib/tv';
	import DecisionCard from './DecisionCard.svelte';

	/**
	 * Every call waiting on the captain in one list, each approved as its weight asks;
	 * the ones sent from here fold into Answered until Firstmate closes them.
	 */
	let {
		view,
		passkey,
		full,
		flash,
		busy,
		onapprove,
		ondecline,
		onshort,
		onopen
	}: {
		view: TvState;
		passkey: boolean;
		full: string;
		flash: string | null;
		busy: string | null;
		onapprove: (d: TvDecision, pick?: string) => void;
		ondecline: (d: TvDecision) => void;
		onshort: () => void;
		onopen: (taskId: string) => void;
	} = $props();

	const open = $derived(view.decisions.filter((d) => !d.sent));
	const sent = $derived(view.decisions.filter((d) => d.sent));
</script>

<section class="screen" aria-label="Decisions">
	<header class="hdr">
		<div class="bar">
			<span class="caps">Decisions</span>
			<div class="end">
				<a class="pill icon" href={full} data-sveltekit-reload aria-label="Full Wheelhouse"
					><ArrowUpRight size={15} aria-hidden="true" /></a
				>
			</div>
		</div>
		<h1>{open.length || 'Nothing'} <em>{open.length === 1 ? 'waits' : 'wait'}</em> on you</h1>
		{#if !view.canAnswer}<div class="sub">
				Answering is off here: messaging to Firstmate isn’t set up.
			</div>{/if}
	</header>
	{#each open as d (d.id)}
		<DecisionCard
			{d}
			weight={weightOf(d, passkey)}
			flash={flash === d.id}
			busy={busy === d.id || !view.canAnswer}
			{onapprove}
			{ondecline}
			{onshort}
			{onopen}
		/>
	{:else}
		<p class="empty">Nothing waits on you. Firstmate will ask here when it needs a call.</p>
	{/each}
	{#if sent.length}
		<div class="sec"><span class="caps">Answered</span><span class="rule"></span></div>
		{#each sent as d (d.id)}
			<DecisionCard {d} weight={weightOf(d, passkey)} {onapprove} {ondecline} {onshort} {onopen} />
		{/each}
	{/if}
</section>
