<script lang="ts">
	import { page } from '$app/state';
	import {
		ArrowRight,
		Check,
		ExternalLink,
		LoaderCircle,
		MessagesSquare,
		Send,
		Undo2,
		UserPlus
	} from '@lucide/svelte';
	import {
		applyWithFirstmate,
		askReview,
		markApplied,
		prLoop,
		withdraw
	} from '$lib/client/reviewloop';
	import { selectedFleet } from '$lib/client/fleets';
	import {
		isOpen,
		LIMITS,
		stateLine,
		steps,
		type PrLoopView,
		type ReviewRequest
	} from '$lib/reviewrequests';
	import AskFleetReview from './AskFleetReview.svelte';
	import VerdictView from './VerdictView.svelte';

	/**
	 * The fleet review loop on a task's PR (lib/reviewrequests.ts): *Ask the fleet to review*,
	 * to a teammate by name or anyone in the fleet, with a note; then where the request
	 * stands, step by step, and the verdict when it lands, with **Let my first mate apply
	 * this**. With nobody else in the fleet it offers Invite a teammate instead. While the loop is off for every fleet this Mac is in, the PR keeps the comms ask
	 * (AskFleetReview). It asks the fleet selected in the header, never which; with another
	 * selected, or none, it says so. The PR is the task's own: the server never takes an address
	 * from here.
	 */
	let { taskId, prUrl, open }: { taskId: string; prUrl: string; open: boolean } = $props();

	let view = $state<PrLoopView | null>(null);
	let loaded = $state(false);
	let to = $state('anyone');
	let note = $state('');
	let busy = $state<string | null>(null);
	let failure = $state('');
	const token = $derived(page.data.sessionToken as string);

	async function load(id = taskId) {
		const v = await prLoop(id);
		if (id !== taskId) return;
		view = v;
		loaded = true;
	}

	$effect(() => {
		void prUrl;
		void load(taskId);
	});

	const current = $derived(view?.requests.find(isOpen) ?? null);
	const earlier = $derived(view?.requests.filter((r) => r !== current).slice(0, 3) ?? []);
	/** The fleet selected in the header, while the loop is on there; '' otherwise. */
	const fleet = $derived(view?.fleets.find((f) => f.slug === selectedFleet())?.slug ?? '');
	const teammates = $derived(view?.fleets.find((f) => f.slug === fleet)?.teammates ?? []);
	const fleetName = $derived(view?.fleets.find((f) => f.slug === fleet)?.name ?? fleet);
	const applying = $derived(
		current
			? (view?.asks.find(
					(a) => a.request === current.id && a.kind === 'apply' && a.answered === null
				) ?? null)
			: null
	);

	// While a request moves, follow it: the teammate accepts, their first mate passes, they send.
	$effect(() => {
		if (!current) return;
		const t = setInterval(() => void load(), 15_000);
		return () => clearInterval(t);
	});

	async function run(what: string, fn: () => Promise<unknown>) {
		if (busy) return;
		busy = what;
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

	const ask = () =>
		run('ask', async () => {
			await askReview({ fleet, task: taskId, to, note: note.trim() }, token);
			note = '';
		});
	const apply = (r: ReviewRequest) =>
		run('apply', () => applyWithFirstmate(r.fleet.slug, r.id, taskId, token));
	const dealt = (r: ReviewRequest) => run('dealt', () => markApplied(r.fleet.slug, r.id, token));
	const back = (r: ReviewRequest) => run('withdraw', () => withdraw(r.fleet.slug, r.id, token));

	const who = (r: ReviewRequest) =>
		'anyone' in r.to ? `anyone in ${r.fleet.name}` : `${r.to.person.name} · ${r.fleet.name}`;
</script>

{#if loaded && view && view.fleets.length}
	<section class="mt-3 space-y-3 text-sm" data-testid="review-loop">
		{#if current}
			{@render request(current)}
		{:else if open && !fleet}
			<p
				class="rounded-lg border border-dashed bg-card px-3 py-3 text-muted-foreground"
				data-testid="review-loop-unselected"
			>
				To ask the fleet to review, select {view.fleets.length === 1
					? view.fleets[0].name
					: 'the fleet'} in the header’s Fleet switcher.
			</p>
		{:else if open && !teammates.some((t) => t.login)}
			<div class="space-y-2 rounded-lg border bg-card px-3 py-3" data-testid="review-loop-invite">
				<p class="mono-label">Ask the fleet to review</p>
				<p class="text-muted-foreground">
					Nobody else is in {fleetName} yet. Invite a teammate, and once they’re in you can ask them to
					review.
				</p>
				<a
					href="/fleet/people"
					class="inline-flex h-8 items-center gap-1.5 rounded-md bg-foreground px-3 text-sm font-medium text-background hover:opacity-90"
					><UserPlus class="size-3.5" aria-hidden="true" />Invite a teammate</a
				>
			</div>
		{:else if open}
			<form
				class="space-y-2 rounded-lg border bg-card px-3 py-3"
				onsubmit={(e) => {
					e.preventDefault();
					void ask();
				}}
				data-testid="review-loop-ask"
			>
				<p class="mono-label">Ask the fleet to review</p>
				<div class="flex flex-wrap items-center gap-2">
					<label class="sr-only" for="review-loop-to">Who reviews it</label>
					<select
						id="review-loop-to"
						class="h-8 max-w-full min-w-0 rounded-md border bg-background px-2 text-sm"
						bind:value={to}
						disabled={busy !== null}
						data-testid="review-loop-to"
					>
						<option value="anyone">Anyone in {fleetName}</option>
						{#each teammates.filter((t) => t.login) as t (t.id)}
							<option value={t.login}>{t.name}{t.online ? '' : ' (away)'}</option>
						{/each}
					</select>
				</div>
				<label class="sr-only" for="review-loop-note">A note for the reviewer</label>
				<textarea
					id="review-loop-note"
					class="block min-h-14 w-full rounded-md border bg-background px-2.5 py-1.5 text-sm"
					maxlength={LIMITS.note}
					placeholder="A note for them (optional): what to look at, what to skip"
					bind:value={note}
					disabled={busy !== null}
					data-testid="review-loop-note"></textarea>
				<div class="flex flex-wrap items-center gap-x-3 gap-y-1">
					<button
						type="submit"
						class="inline-flex h-8 items-center gap-1.5 rounded-md bg-foreground px-3 text-sm font-medium text-background hover:opacity-90 disabled:opacity-60"
						disabled={busy !== null || !fleet}
						data-testid="review-loop-send"
						>{#if busy === 'ask'}<LoaderCircle
								class="size-3.5 animate-spin"
								aria-hidden="true"
							/>{:else}<MessagesSquare class="size-3.5" aria-hidden="true" />{/if}Ask {to ===
						'anyone'
							? 'the fleet'
							: (teammates.find((t) => t.login === to)?.name ?? 'them')} to review</button
					>
					<span class="text-xs text-muted-foreground"
						>They see the PR’s title, size and link, and your note. Their first mate reads the diff
						on GitHub.</span
					>
				</div>
			</form>
		{/if}
		{#if earlier.length}
			<ul class="space-y-1 text-xs text-muted-foreground" data-testid="review-loop-earlier">
				{#each earlier as r (r.id)}
					<li class="flex flex-wrap items-center gap-x-2">
						<span>Asked {who(r)}</span><span>· {stateLine(r)}</span>
						{#if r.verdict?.github?.url}<a
								href={r.verdict.github.url}
								target="_blank"
								rel="noreferrer"
								class="text-sea hover:underline">Their review on GitHub</a
							>{/if}
					</li>
				{/each}
			</ul>
		{/if}
		{#if failure}<p class="text-danger" role="alert">{failure}</p>{/if}
		<a
			href="/fleet/reviews"
			class="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
			data-testid="review-loop-all"
			>All your review requests<ArrowRight class="size-3" aria-hidden="true" /></a
		>
	</section>
{:else if loaded}
	<AskFleetReview {taskId} {prUrl} {open} />
{/if}

{#snippet request(r: ReviewRequest)}
	<div
		class="rounded-lg border bg-card px-3 py-3"
		data-testid="review-loop-request"
		data-state={r.state}
	>
		<p class="flex flex-wrap items-baseline gap-x-2">
			<span class="mono-label">Fleet review</span>
			<span class="font-medium">Asked {who(r)}</span>
		</p>
		<ol
			class="mt-2 flex flex-wrap items-center gap-x-1 gap-y-1 text-xs"
			aria-label="Where it stands"
		>
			{#each steps(r) as s, i (s.key)}
				{#if i}<li aria-hidden="true" class="text-muted-foreground/50">—</li>{/if}
				<li
					class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 {s.done
						? 'bg-teal/10 text-teal'
						: 'text-muted-foreground'}"
					data-step={s.key}
					data-done={s.done}
				>
					{#if s.done}<Check class="size-3" aria-hidden="true" />{/if}{s.label}
				</li>
			{/each}
		</ol>
		<p class="mt-2 text-muted-foreground" data-testid="review-loop-state">{stateLine(r)}</p>
		{#if r.note}<p class="mt-1 text-xs text-muted-foreground">Your note: “{r.note}”</p>{/if}

		{#if r.state === 'verdict' && r.verdict}
			<div class="mt-3"><VerdictView request={r} /></div>
			<div class="mt-3 flex flex-wrap items-center gap-2">
				{#if applying}
					<p class="flex items-center gap-1.5 text-xs text-teal" data-testid="review-loop-applying">
						<LoaderCircle class="size-3.5 animate-spin" aria-hidden="true" />Your first mate is
						applying it. It tells the fleet when it is done.
					</p>
				{:else}
					<button
						type="button"
						class="inline-flex h-8 items-center gap-1.5 rounded-md bg-foreground px-3 text-sm font-medium text-background hover:opacity-90 disabled:opacity-60"
						disabled={busy !== null}
						onclick={() => apply(r)}
						data-testid="review-loop-apply"
						>{#if busy === 'apply'}<LoaderCircle
								class="size-3.5 animate-spin"
								aria-hidden="true"
							/>{:else}<Send class="size-3.5" aria-hidden="true" />{/if}Let my first mate apply this</button
					>
				{/if}
				<button
					type="button"
					class="inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-sm hover:bg-muted disabled:opacity-60"
					disabled={busy !== null}
					onclick={() => dealt(r)}
					data-testid="review-loop-dealt">Mark as dealt with</button
				>
			</div>
		{:else if r.state !== 'verdict'}
			<div class="mt-2 flex flex-wrap items-center gap-3">
				<a
					href={r.pr.url}
					target="_blank"
					rel="noreferrer"
					class="inline-flex items-center gap-1 text-xs text-sea hover:underline"
					>The PR on GitHub<ExternalLink class="size-3" aria-hidden="true" /></a
				>
				<button
					type="button"
					class="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline disabled:opacity-60"
					disabled={busy !== null}
					onclick={() => back(r)}
					data-testid="review-loop-withdraw"
					><Undo2 class="size-3" aria-hidden="true" />Withdraw the request</button
				>
			</div>
		{/if}
	</div>
{/snippet}
