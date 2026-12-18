<script lang="ts">
	import { page } from '$app/state';
	import { Check, Send } from '@lucide/svelte';
	import { fleetFeedback } from '$lib/client/fleetfeedback.svelte';
	import type { PreviewReview, ReviewVerdict } from '$lib/fleetreview';

	/**
	 * The verdicts fleet members sent on a preview the captain shared
	 * (lib/fleetreview.ts), shown to the captain first: each one's word, summary and
	 * points, and **Pass to Firstmate**, which sends Firstmate the pack (or the
	 * approval) in the reviewer's name, for the same task. `only` shows one reviewer's.
	 */
	let {
		review,
		only = null,
		onpassed
	}: {
		review: PreviewReview;
		only?: string | null;
		/** A verdict went to Firstmate (its fleet card records it as handed). */
		onpassed?: (v: ReviewVerdict) => void;
	} = $props();

	const token = $derived((page.data.sessionToken as string) ?? '');
	const shown = $derived(
		only ? review.verdicts.filter((v) => v.reviewer.id === only) : review.verdicts
	);
	let busy = $state<string | null>(null);
	let failure = $state<Record<string, string>>({});

	async function pass(v: ReviewVerdict) {
		busy = v.reviewer.id;
		const got = await fleetFeedback.pass(review.id, v.reviewer.id, token);
		busy = null;
		failure = { ...failure, [v.reviewer.id]: got.ok ? '' : got.error };
		if (got.ok) onpassed?.(v);
	}

	const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
	const SEVERITY: Record<string, string> = {
		must: 'Must fix',
		should: 'Should fix',
		could: 'Could do',
		none: 'Keep'
	};
</script>

<ul class="space-y-2" data-fleet-verdicts>
	{#each shown as v (v.reviewer.id)}
		<li class="rounded-lg border bg-card px-3 py-2.5 text-sm" data-fleet-verdict={v.verdict}>
			<p>
				<b>{v.reviewer.name}</b>
				<span class={v.verdict === 'approve' ? 'text-teal' : 'text-gold'}
					>{v.verdict === 'approve' ? 'approves' : 'requests changes'}</span
				>
				<span class="text-xs text-muted-foreground"
					>· {Math.max(1, Math.round(v.counts.seconds / 60))} min · {plural(
						v.counts.remarks,
						'remark'
					)}{v.counts.screenshots ? ` · ${plural(v.counts.screenshots, 'screenshot')}` : ''}</span
				>
			</p>
			<!-- On its fleet card the summary is the card's own body already. -->
			{#if v.summary && !only}<p class="mt-1 text-muted-foreground">{v.summary}</p>{/if}
			{#if v.verdict === 'changes' && v.points.length}
				<ol class="mt-2 space-y-1">
					{#each v.points as p, i (i)}
						<li class="flex gap-2">
							<span
								class="shrink-0 rounded border px-1 font-mono text-[10.5px] {p.severity === 'must'
									? 'border-danger/40 text-danger'
									: 'text-muted-foreground'}">{SEVERITY[p.severity ?? ''] ?? 'Note'}</span
							>
							<span class="min-w-0"
								><b class="font-medium">{p.title}</b>{#if p.where}<span
										class="text-xs text-muted-foreground"
									>
										· {p.where}</span
									>{/if}</span
							>
						</li>
					{/each}
				</ol>
			{/if}
			<div class="mt-2 flex items-center gap-2">
				{#if v.passedAt}
					<span class="inline-flex items-center gap-1 text-xs text-teal"
						><Check class="size-3.5" aria-hidden="true" />Passed to Firstmate</span
					>
				{:else}
					<button
						type="button"
						class="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-semibold whitespace-nowrap text-primary-foreground hover:bg-primary/85 disabled:opacity-50"
						disabled={busy === v.reviewer.id}
						onclick={() => pass(v)}
						data-fleet-verdict-pass
						><Send class="size-3.5" aria-hidden="true" />Pass to Firstmate</button
					>
					<span class="text-xs text-muted-foreground">For this task’s worker, in their name.</span>
				{/if}
			</div>
			{#if failure[v.reviewer.id]}
				<p class="mt-1 text-xs text-danger" role="alert">{failure[v.reviewer.id]}</p>
			{/if}
		</li>
	{/each}
</ul>
