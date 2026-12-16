<script lang="ts">
	import { Check, KeyRound } from '@lucide/svelte';
	import { WEIGHT_LABEL, type Weight } from '$lib/phone';
	import type { TvDecision } from '$lib/tv';
	import HoldButton from './HoldButton.svelte';
	import KindIcon from './KindIcon.svelte';

	/**
	 * One open decision, approved as its weight asks (lib/phone.ts weightOf): one tap
	 * (with Undo, which the page offers), a hold, one of its options, or the captain's
	 * passkey. Decline… asks why first. Once sent, it says so until Firstmate closes it.
	 */
	let {
		d,
		weight,
		flash = false,
		busy = false,
		inline = false,
		onapprove,
		ondecline,
		onshort,
		onopen
	}: {
		d: TvDecision;
		weight: Weight;
		flash?: boolean;
		busy?: boolean;
		/** Inside its task, under the callout that already asks it: the answer alone. */
		inline?: boolean;
		onapprove: (d: TvDecision, pick?: string) => void;
		ondecline: (d: TvDecision) => void;
		onshort: () => void;
		onopen?: (taskId: string) => void;
	} = $props();
</script>

<article class="dec" class:done={!!d.sent} class:flash data-decision={d.id}>
	{#if !inline}<div class="top">
			<span class="t-gold"><KindIcon kind={d.kind} /></span>
			<span class="proj">{d.project ? `${d.project} · ` : ''}{d.taskTitle}</span>
			{#if !d.sent}<span class="risk {weight}"
					>{#if weight === 'passkey'}<KeyRound size={11} aria-hidden="true" />{/if}{WEIGHT_LABEL[
						weight
					]}</span
				>{/if}
		</div>
		<div class="q">{d.title}</div>{/if}
	{#if d.sent}
		<div class="res"><Check size={17} aria-hidden="true" />Sent to Firstmate</div>
	{:else}
		{#if !inline && d.context && d.context !== d.title}<div class="ctx">{d.context}</div>{/if}
		{#if d.recommendation}<div class="rec">
				<b class="t-gold">Firstmate recommends:</b>
				{d.recommendation}
			</div>{/if}
		<div class="opts">
			{#if weight === 'choice' && d.picks}
				{#each d.picks.options as o (o.id)}
					<button
						type="button"
						class="btn {o.recommended ? 'gold big' : ''}"
						disabled={busy}
						onclick={() => onapprove(d, o.id)}
						>{o.label}{#if o.recommended}&ensp;· recommended{/if}</button
					>
				{/each}
			{:else if weight === 'hold'}
				<HoldButton onheld={() => onapprove(d)} {onshort} disabled={busy}>{d.approve}</HoldButton>
				<div class="why">Hold to approve. It goes to Firstmate at once.</div>
			{:else if weight === 'passkey'}
				<button type="button" class="btn big work" disabled={busy} onclick={() => onapprove(d)}
					><KeyRound size={18} aria-hidden="true" />Approve with passkey</button
				>
				<div class="why">It touches a secret or can’t be undone, so it needs your passkey.</div>
			{:else}
				<button type="button" class="btn big gold" disabled={busy} onclick={() => onapprove(d)}
					>{d.approve}</button
				>
			{/if}
			<div class="row2">
				<button type="button" class="btn" disabled={busy} onclick={() => ondecline(d)}
					>Decline…</button
				>
				{#if onopen}<button type="button" class="btn" onclick={() => onopen(d.taskId)}
						>Open task</button
					>{/if}
			</div>
		</div>
	{/if}
</article>
