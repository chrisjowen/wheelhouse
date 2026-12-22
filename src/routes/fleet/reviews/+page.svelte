<script lang="ts">
	import { page } from '$app/state';
	import { CircleCheck, ExternalLink, LoaderCircle } from '@lucide/svelte';
	import { accept, decline, loopView } from '$lib/client/reviewloop';
	import {
		askedOf,
		stateLine,
		type CountsRow,
		type RequestGithub,
		type ReviewLoopView,
		type ReviewRequest
	} from '$lib/reviewrequests';
	import PanelHead from '$lib/components/wh/fleet/panels/PanelHead.svelte';
	import ReviewEditor from '$lib/components/wh/fleet/ReviewEditor.svelte';
	import VerdictView from '$lib/components/wh/fleet/VerdictView.svelte';

	/**
	 * Fleet → Reviews, the fleet review loop's own page (lib/reviewrequests.ts): requests asked
	 * of the captain (Accept or Decline), the ones they are reviewing, each with their first
	 * mate's first pass to finish and send, the ones they asked, and what is done, with the
	 * counts for them and the fleet. `?request=<id>` opens that one. There while Settings →
	 * Experimental → Fleet review loop is on (hooks.server.ts), in every fleet Fleetyard has it
	 * on for the captain.
	 */
	let view = $state<ReviewLoopView | null>(null);
	let loaded = $state(false);
	let busy = $state<string | null>(null);
	let failure = $state('');
	let sent = $state<{ id: string; github: RequestGithub | null } | null>(null);
	const token = $derived(page.data.sessionToken as string);
	const focus = $derived(page.url.searchParams.get('request'));

	async function load() {
		const v = await loopView();
		if (v) view = v;
		loaded = true;
	}
	$effect(() => {
		void load();
		// The first mate's first pass and the other side's moves arrive as they happen.
		const t = setInterval(() => void load(), 8_000);
		return () => clearInterval(t);
	});

	const all = (k: 'forYou' | 'reviewing' | 'yours' | 'done') =>
		(view?.fleets ?? []).flatMap((f) => f.lists?.[k] ?? []);
	const forYou = $derived(all('forYou'));
	const reviewing = $derived(all('reviewing'));
	const yours = $derived(all('yours'));
	const done = $derived(all('done').slice(0, 20));
	const many = $derived((view?.fleets.length ?? 0) > 1);

	async function run(key: string, fn: () => Promise<unknown>) {
		if (busy) return;
		busy = key;
		failure = '';
		try {
			await fn();
			await load();
		} catch (e) {
			failure = (e as Error).message;
		} finally {
			busy = null;
		}
	}

	const draftOf = (r: ReviewRequest) => view?.drafts.find((d) => d.request === r.id) ?? null;
	const askOf = (r: ReviewRequest) =>
		view?.asks.find((a) => a.request === r.id && a.kind === 'first_pass') ?? null;
	const when = (at: number) =>
		new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short' });
	const size = (r: ReviewRequest) =>
		r.pr.add !== null && r.pr.del !== null ? `+${r.pr.add} −${r.pr.del}` : '';
	const GITHUB_WHY: Record<string, string> = {
		no_token:
			'It wasn’t posted on GitHub: Fleetyard has no GitHub sign-in of yours that can post reviews.',
		not_github: 'It wasn’t posted on GitHub: this PR isn’t on GitHub.',
		github_refused: 'GitHub refused the review, so it wasn’t posted there.',
		github_unreachable: 'GitHub couldn’t be reached, so it wasn’t posted there.'
	};
</script>

<svelte:head><title>Reviews · Fleet · Wheelhouse</title></svelte:head>

<PanelHead
	kicker="Fleet · Review loop"
	title="Review"
	gold="requests"
	sub="Pull requests your teammates asked you to review, and the ones you asked them. Your first mate makes the first pass; you send the verdict."
	testid="fleet-title"
/>

{#if !loaded}
	<p class="mt-6 flex items-center gap-2 text-sm text-muted-foreground">
		<LoaderCircle class="size-4 animate-spin" aria-hidden="true" />Reading your review requests…
	</p>
{:else if !view || !view.fleets.length}
	<p class="mt-6 max-w-prose text-sm text-muted-foreground" data-testid="reviews-off">
		The review loop isn’t on in any fleet this Mac is in. It is switched on for people on Fleetyard;
		ask your fleet’s owner.
	</p>
{:else}
	<section class="mt-6 grid gap-3 sm:grid-cols-2" aria-label="Counts" data-testid="reviews-counts">
		{#each view.fleets as f (f.slug)}
			{#if f.lists?.counts}
				{@const c = f.lists.counts}
				<div class="rounded-lg border bg-card px-4 py-3">
					<p class="mono-label">
						{f.name} · {c.days === 'all' ? 'all time' : `last ${c.days} days`}
					</p>
					{@render row('You', c.you, true)}
					{@render row('The fleet', c.fleet, false)}
				</div>
			{/if}
		{/each}
	</section>

	{#each view.fleets.filter((f) => f.problem) as f (f.slug)}
		<p class="mt-4 text-sm text-danger" role="alert">{f.name}: {f.problem}</p>
	{/each}
	{#if failure}<p class="mt-4 text-sm text-danger" role="alert">{failure}</p>{/if}

	{#if sent}
		<p
			class="mt-6 flex flex-wrap items-center gap-1.5 rounded-lg border border-teal/40 bg-teal/5 px-4 py-2.5 text-sm"
			role="status"
			data-testid="reviews-sent"
		>
			<CircleCheck class="size-4 text-teal" aria-hidden="true" />Verdict sent.
			{#if sent.github?.posted && sent.github.url}<a
					href={sent.github.url}
					target="_blank"
					rel="noreferrer"
					class="text-sea hover:underline">Your review on GitHub</a
				>{:else if sent.github && !sent.github.posted}<span class="text-muted-foreground"
					>{GITHUB_WHY[sent.github.reason ?? ''] ?? sent.github.message ?? ''}</span
				>{/if}
		</p>
	{/if}

	<section class="mt-8" data-testid="reviews-for-you">
		<h2 class="text-lg">Asked of you</h2>
		{#if forYou.length}
			<ul class="mt-3 space-y-3">
				{#each forYou as r (r.id)}
					<li
						class="rounded-lg border border-l-[3px] border-l-sea bg-card px-4 py-3"
						data-request={r.id}
					>
						{@render head(r)}
						<p class="mt-1 text-sm text-muted-foreground">
							{r.requester.name} asks {'anyone' in r.to ? 'anyone in the fleet' : 'you'} ·
							{when(r.createdAt)}
						</p>
						{#if r.note}<p class="mt-1 text-sm">“{r.note}”</p>{/if}
						<div class="mt-3 flex flex-wrap gap-2">
							<button
								type="button"
								class="inline-flex h-8 items-center gap-1.5 rounded-md bg-foreground px-3 text-sm font-medium text-background hover:opacity-90 disabled:opacity-60"
								disabled={busy !== null}
								onclick={() => run(`accept-${r.id}`, () => accept(r.fleet.slug, r.id, token))}
								data-testid="reviews-accept"
								>{#if busy === `accept-${r.id}`}<LoaderCircle
										class="size-3.5 animate-spin"
										aria-hidden="true"
									/>{/if}Accept</button
							>
							<button
								type="button"
								class="inline-flex h-8 items-center rounded-md border px-3 text-sm hover:bg-muted disabled:opacity-60"
								disabled={busy !== null}
								onclick={() => run(`decline-${r.id}`, () => decline(r.fleet.slug, r.id, token))}
								data-testid="reviews-decline">Decline</button
							>
						</div>
					</li>
				{/each}
			</ul>
		{:else}
			<p class="mt-2 text-sm text-muted-foreground">Nothing waits for you.</p>
		{/if}
	</section>

	<section class="mt-8" data-testid="reviews-reviewing">
		<h2 class="text-lg">You’re reviewing</h2>
		{#if reviewing.length}
			<ul class="mt-3 space-y-4">
				{#each reviewing as r (r.id)}
					<li
						class="rounded-lg border bg-card px-4 py-4 {focus === r.id ? 'ring-1 ring-sea/50' : ''}"
						data-request={r.id}
					>
						{@render head(r)}
						<p class="mt-1 mb-3 text-sm text-muted-foreground">
							For {r.requester.name} · accepted {r.acceptedAt ? when(r.acceptedAt) : ''}
						</p>
						<ReviewEditor
							request={r}
							draft={draftOf(r)}
							ask={askOf(r)}
							{token}
							onsent={(github) => {
								sent = { id: r.id, github };
								void load();
							}}
						/>
					</li>
				{/each}
			</ul>
		{:else}
			<p class="mt-2 text-sm text-muted-foreground">You’re not reviewing anything now.</p>
		{/if}
	</section>

	<section class="mt-8" data-testid="reviews-yours">
		<h2 class="text-lg">You asked</h2>
		{#if yours.length}
			<ul class="mt-3 divide-y rounded-lg border bg-card">
				{#each yours as r (r.id)}
					<li class="px-4 py-3" data-request={r.id}>
						{@render head(r)}
						<p class="mt-1 text-sm text-muted-foreground">
							Asked {askedOf(r)} · {stateLine(r)}
						</p>
						{#if r.state === 'verdict' && r.verdict}<div class="mt-2">
								<VerdictView request={r} />
								<p class="mt-2 text-xs text-muted-foreground">
									Apply it from the PR on its task, or from its card in the Fleet thread.
								</p>
							</div>{/if}
					</li>
				{/each}
			</ul>
		{:else}
			<p class="mt-2 text-sm text-muted-foreground">
				Nothing open. Ask from a task’s pull request: Ask the fleet to review.
			</p>
		{/if}
	</section>

	{#if done.length}
		<section class="mt-8" data-testid="reviews-done">
			<h2 class="text-lg">Done</h2>
			<ul class="mt-3 divide-y rounded-lg border bg-card text-sm">
				{#each done as r (r.id)}
					<li class="flex flex-wrap items-baseline gap-x-2 px-4 py-2">
						<a href={r.pr.url} target="_blank" rel="noreferrer" class="text-sea hover:underline"
							>{r.pr.title}</a
						>
						<span class="text-muted-foreground"
							>{r.yours ? `asked ${askedOf(r)}` : `for ${r.requester.name}`} · {stateLine(r)} · {when(
								r.updatedAt
							)}</span
						>
					</li>
				{/each}
			</ul>
		</section>
	{/if}
{/if}

{#snippet head(r: ReviewRequest)}
	<p class="flex flex-wrap items-baseline gap-x-2">
		<a
			href={r.pr.url}
			target="_blank"
			rel="noreferrer"
			class="inline-flex items-center gap-1 font-medium hover:underline"
			>{r.pr.title}<ExternalLink class="size-3 text-muted-foreground" aria-hidden="true" /></a
		>
		<span class="font-mono text-xs text-muted-foreground"
			>{r.pr.repo}#{r.pr.number}{size(r) ? ` · ${size(r)}` : ''}{many
				? ` · ${r.fleet.name}`
				: ''}</span
		>
	</p>
{/snippet}

{#snippet row(label: string, c: CountsRow, mine: boolean)}
	<p class="mt-1.5 flex flex-wrap gap-x-3 text-sm" data-counts={mine ? 'you' : 'fleet'}>
		<span class="w-20 text-muted-foreground">{label}</span>
		<span><strong class="font-semibold">{c.sent}</strong> sent</span>
		<span><strong class="font-semibold">{c.accepted}</strong> accepted</span>
		<span><strong class="font-semibold">{c.finished}</strong> finished</span>
		<span><strong class="font-semibold">{c.applied}</strong> applied</span>
	</p>
{/snippet}
