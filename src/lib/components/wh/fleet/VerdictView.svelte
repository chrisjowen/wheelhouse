<script lang="ts">
	import { ExternalLink } from '@lucide/svelte';
	import {
		noteWhere,
		VERDICT_WORDS,
		type RequestNote,
		type RequestVerdict,
		type ReviewRequest
	} from '$lib/reviewrequests';

	/**
	 * A teammate's verdict on a PR, from the fleet review loop (lib/reviewrequests.ts): the
	 * verdict, who gave it, their summary and each note at its place in the PR, and their
	 * review on GitHub when it was posted there. From a request, or a `verdict` card's `review`.
	 */
	let {
		request = null,
		verdict = null
	}: {
		request?: ReviewRequest | null;
		verdict?: {
			verdict: RequestVerdict;
			reviewer: { name: string };
			summary: string | null;
			notes: RequestNote[];
			github: { posted: boolean; url: string | null } | null;
			prUrl?: string | null;
		} | null;
	} = $props();

	const v = $derived(
		request?.verdict
			? {
					verdict: request.verdict.verdict,
					reviewer: { name: request.reviewer?.name ?? 'Your teammate' },
					summary: request.verdict.summary,
					notes: request.verdict.notes,
					github: request.verdict.github,
					prUrl: request.pr.url
				}
			: verdict
	);
	const TONE: Record<string, string> = {
		teal: 'bg-teal/10 text-teal',
		sea: 'bg-sea/10 text-sea',
		warning: 'bg-warning/10 text-warning'
	};
	/** A note's place on GitHub: the PR's changed files (GitHub has no stable link to a line there). */
	const filesHref = $derived(v?.prUrl ? `${v.prUrl.replace(/\/+$/, '')}/files` : null);
</script>

{#if v}
	<div class="space-y-2" data-testid="verdict-view" data-verdict={v.verdict}>
		<p class="flex flex-wrap items-center gap-x-2 gap-y-1">
			<span
				class="rounded px-1.5 text-xs leading-[1.15rem] font-medium {TONE[
					VERDICT_WORDS[v.verdict].tone
				]}">{VERDICT_WORDS[v.verdict].label}</span
			>
			<span class="text-xs text-muted-foreground">from {v.reviewer.name}</span>
			{#if v.github?.posted && v.github.url}
				<a
					href={v.github.url}
					target="_blank"
					rel="noreferrer"
					class="inline-flex items-center gap-1 text-xs text-sea hover:underline"
					data-testid="verdict-github"
					>Their review on GitHub<ExternalLink class="size-3" aria-hidden="true" /></a
				>
			{/if}
		</p>
		{#if v.summary}<p class="text-sm leading-relaxed whitespace-pre-line">{v.summary}</p>{/if}
		{#if v.notes.length}
			<ol class="divide-y rounded-md border text-sm" data-testid="verdict-notes">
				{#each v.notes as n, i (i)}
					<li class="px-2.5 py-1.5">
						{#if noteWhere(n)}
							{#if filesHref}<a
									href={filesHref}
									target="_blank"
									rel="noreferrer"
									class="font-mono text-[0.72rem] text-sea hover:underline">{noteWhere(n)}</a
								>{:else}<span class="font-mono text-[0.72rem] text-muted-foreground"
									>{noteWhere(n)}</span
								>{/if}
						{/if}
						<p class="leading-snug whitespace-pre-line">{n.body}</p>
					</li>
				{/each}
			</ol>
		{/if}
	</div>
{/if}
