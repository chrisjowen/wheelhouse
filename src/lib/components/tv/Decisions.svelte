<script lang="ts">
	import type { TvDecision } from '$lib/tv';
	import Icon from './Icon.svelte';

	/**
	 * The decisions waiting on the captain. Three kinds: hold OK to approve, pick an
	 * option, and needs your passkey (the TV only sends that one to the phone).
	 */
	let {
		decisions,
		canAnswer,
		ondecline,
		onpick,
		onphone,
		onopen,
		onvoice
	}: {
		decisions: TvDecision[];
		canAnswer: boolean;
		ondecline: (d: TvDecision) => void;
		onpick: (d: TvDecision, option: string, label: string) => void;
		onphone: (d: TvDecision) => void;
		onopen: (taskId: string) => void;
		onvoice: (d: TvDecision) => void;
	} = $props();

	const open = $derived(decisions.filter((d) => !d.sent).length);
</script>

<section class="screen">
	<div class="head">
		<h1>Decisions</h1>
		<p class="sub">
			{#if open}<b>{open} wait{open === 1 ? 's' : ''} on you</b> · approve or decline from the remote{:else}<span
					class="t-teal">Nothing waits on you</span
				>{/if}
			{#if !canAnswer}· answering is off until Firstmate’s messages work{/if}
		</p>
	</div>
	<div class="list" data-scroll="y" data-pad="60">
		{#each decisions as d (d.id)}
			<div class="dec" class:done={!!d.sent}>
				<div class="top">
					<Icon name="flag" /><span>{d.project ?? d.taskTitle}</span>
					{#if d.phone}<span class="phoneonly"><Icon name="phone" />Needs your passkey</span>{/if}
				</div>
				<div class="q">{d.title}</div>
				{#if d.context && d.context !== d.title}<div class="ctx">{d.context}</div>{/if}
				{#if d.sent}
					<div class="res">
						<Icon name="check" /><span>Answer sent · Firstmate will close it</span>
					</div>
				{:else}
					<div class="opts" data-group="dec-{d.id}">
						{#if d.phone}
							<button type="button" tabindex="-1" class="btn gold" data-f onclick={() => onphone(d)}
								><Icon name="phone" />Send to my phone</button
							>
						{:else if d.picks}
							{#each d.picks.options as o, i (o.id)}
								<button
									type="button"
									tabindex="-1"
									class="btn"
									class:gold={o.recommended ||
										(i === 0 && !d.picks.options.some((x) => x.recommended))}
									data-f
									onclick={() => onpick(d, o.id, o.label)}
								>
									{o.label}{o.recommended ? ' (recommended)' : ''}
								</button>
							{/each}
							<button type="button" tabindex="-1" class="btn" data-f onclick={() => onvoice(d)}
								><Icon name="mic" />Answer by voice</button
							>
						{:else}
							<div class="btn gold" data-f data-hold={d.id}>
								<span class="fill"></span><Icon name="check" />{d.approve}<span class="hint"
									>Hold OK</span
								>
							</div>
							<button type="button" tabindex="-1" class="btn" data-f onclick={() => ondecline(d)}
								>Decline…</button
							>
							<button
								type="button"
								tabindex="-1"
								class="btn"
								data-f
								onclick={() => onopen(d.taskId)}>Open the task</button
							>
						{/if}
					</div>
				{/if}
			</div>
		{:else}
			<p class="empty">Nothing waits on you. Firstmate will put anything that does here.</p>
		{/each}
	</div>
</section>
