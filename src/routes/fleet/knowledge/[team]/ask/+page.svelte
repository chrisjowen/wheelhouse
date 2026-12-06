<script lang="ts">
	import { CircleHelp, ExternalLink, Send } from '@lucide/svelte';
	import {
		kindStyle,
		splitTitle,
		suggestedQuestions,
		type KnowledgeGraph
	} from '$lib/knowledge-portal';
	import {
		portalHref,
		type PortalAnswer,
		type PortalOverview,
		type PortalResult
	} from '$lib/portal';
	import AskBar from '$lib/components/wh/knowledge-portal/AskBar.svelte';
	import KindMark from '$lib/components/wh/knowledge-portal/KindMark.svelte';
	import Ticked from '$lib/components/wh/portal/Ticked.svelte';

	/**
	 * Ask the team's knowledge: what its Docket holds for the question, as the records it found,
	 * each cited with its kind, owner and what is not known of it. No model writes the answer, so
	 * when nothing matches it says so plainly and offers to send a crew to find out.
	 */
	let { data } = $props();
	const team = $derived(data.team as string);
	const result = $derived(data.overview as PortalResult<PortalOverview> | null);
	const o = $derived(result?.ok ? result.value : null);
	const graph = $derived(data.graph as Promise<KnowledgeGraph | null>);
	const q = $derived(data.q as string);
	const answer = $derived(data.answer as PortalResult<PortalAnswer> | null);
	const crew = $derived(
		`/?draft=${encodeURIComponent(
			`Send a crew to find out, for ${o?.team.name ?? team}’s knowledge: ${q} File what it finds with its evidence.`
		)}`
	);
</script>

<svelte:head><title>Ask · {o ? o.team.name : 'Knowledge'} · Wheelhouse</title></svelte:head>

<section class="mt-6 max-w-3xl">
	{#await graph}
		<AskBar {team} {q} big suggestions={q ? [] : suggestedQuestions(null)} />
	{:then g}
		<AskBar {team} {q} big suggestions={q ? [] : suggestedQuestions(g)} />
	{/await}
</section>

{#if answer && !answer.ok}
	<p class="mt-6 text-sm text-danger" role="alert">{answer.message}</p>
{:else if answer?.ok}
	{@const a = answer.value}
	<section class="mt-6 max-w-3xl" data-testid="portal-answer" aria-label="Answer">
		{#if a.notRecorded}
			<div class="rounded-lg border border-dashed bg-card px-5 py-5" data-testid="ask-not-known">
				<div class="flex items-start gap-3">
					<CircleHelp class="mt-0.5 size-5 shrink-0 text-gold" aria-hidden="true" />
					<div class="min-w-0">
						<p class="font-medium">Not known yet</p>
						<p class="mt-1 text-sm text-muted-foreground">
							Nothing the crews filed matches “{a.q}”. The answer is not made up: it is only what
							was filed, with its evidence.
						</p>
						<a
							class="mt-3 inline-flex items-center gap-1.5 rounded-md bg-gold px-3 py-1.5 text-sm font-semibold text-background hover:opacity-90"
							href={crew}><Send class="size-3.5" aria-hidden="true" />Send a crew to find out</a
						>
					</div>
				</div>
			</div>
		{:else}
			<p class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
				<span
					>From <b class="text-foreground"
						>{a.matches.length} record{a.matches.length === 1 ? '' : 's'}</b
					>, straight from what crews filed</span
				>
				{#if a.fullPortal}<a
						class="inline-flex items-center gap-1 text-gold hover:underline"
						href={a.fullPortal}
						target="_blank"
						rel="noreferrer">Ask on Fleetyard, with sources<ExternalLink class="size-3" /></a
					>{/if}
			</p>
			<ol class="mt-3 grid grid-cols-1 gap-3">
				{#each a.matches as m, i (m.id)}
					<li
						class="rounded-lg border bg-card px-4 py-3"
						style="border-left: 3px solid {kindStyle(m.type).tone}"
					>
						<div class="flex items-start gap-3">
							<span class="mt-0.5 font-mono text-xs text-muted-foreground">{i + 1}</span>
							<KindMark type={m.type} size="sm" />
							<div class="min-w-0 flex-1">
								<a class="font-medium hover:underline" href={portalHref(team, m.id)}
									>{splitTitle(m.title).name}</a
								>
								<span class="ml-1 text-xs text-muted-foreground">{m.typeName}</span>
								{#if m.summary}<p class="mt-1 line-clamp-3 text-sm text-muted-foreground">
										<Ticked text={m.summary} />
									</p>{/if}
								<div class="mt-2 flex flex-wrap gap-1.5 text-xs">
									{#each m.owners as w, j (j)}<span class="rounded-full border px-2 py-px"
											>Owner · {splitTitle(w).name}</span
										>{/each}
									{#each m.notKnown as n, j (j)}<span
											class="rounded-full border border-dashed px-2 py-px text-muted-foreground"
											>Not known: {n}</span
										>{/each}
									<a
										class="rounded-full border border-gold/40 px-2 py-px font-mono text-gold hover:bg-gold/10"
										href={portalHref(team, m.id)}>{m.id}</a
									>
								</div>
							</div>
						</div>
					</li>
				{/each}
			</ol>
		{/if}
	</section>
{/if}
