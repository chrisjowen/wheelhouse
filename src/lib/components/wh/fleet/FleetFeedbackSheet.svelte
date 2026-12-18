<script lang="ts">
	import { page } from '$app/state';
	import { Check, Copy, LoaderCircle, Send, Square, TriangleAlert } from '@lucide/svelte';
	import * as Dialog from '$lib/components/ui/dialog';
	import { fleetFeedback, type FleetPeople } from '$lib/client/fleetfeedback.svelte';
	import {
		CLOSE_WORDS,
		names,
		REVIEW_LENGTHS,
		reviewLive,
		type PreviewReview
	} from '$lib/fleetreview';
	import FleetVerdicts from './FleetVerdicts.svelte';

	/**
	 * Request feedback from fleet (lib/fleetreview.ts), the sheet Review ▾ opens:
	 *
	 * - **Request**: which of the captain's fleets, who reviews (people they pick, or
	 *   everyone in it; fleet members only), whether reviewers may click and type in
	 *   the app or only look, whether they may talk with the scribe (which runs here,
	 *   on the captain's allowance), how long, and a note. A box says plainly who can
	 *   open it. Fleetyard then asks for the captain's passkey on a page of its own.
	 * - **Manage**: each reviewer and where they are, Remove, Extend, the link on
	 *   Fleetyard, and Stop sharing, which asks first. Verdicts that came back show
	 *   here too, each with Pass to Firstmate.
	 *
	 * One per page; `fleetFeedback.sheet` says which, and for which preview.
	 */

	const token = $derived((page.data.sessionToken as string) ?? '');
	const sheet = $derived(fleetFeedback.sheet);
	const review = $derived(sheet ? fleetFeedback.latest(sheet.task.id) : null);
	const manage = $derived(sheet?.kind === 'manage' && review !== null);

	let people = $state<FleetPeople | null>(null);
	let fleet = $state('');
	let who = $state<'people' | 'everyone'>('people');
	let picked = $state<Record<string, boolean>>({});
	let click = $state(true);
	let scribe = $state(true);
	let minutes = $state(24 * 60);
	let note = $state('');
	let busy = $state(false);
	let failure = $state('');
	let confirmStop = $state(false);
	let copied = $state(false);

	$effect(() => {
		if (sheet?.kind !== 'request') return;
		failure = '';
		void fleetFeedback.loadPeople().then((p) => {
			people = p;
			if (!p.fleets.some((f) => f.slug === fleet)) fleet = p.fleets[0]?.slug ?? '';
		});
	});
	$effect(() => {
		if (!sheet) confirmStop = false;
	});

	const chosen = $derived(people?.fleets.find((f) => f.slug === fleet) ?? null);
	// What the fleet allows: longer than its limit, clicking or the scribe where it forbids them, is not offered.
	const lengths = $derived(
		REVIEW_LENGTHS.filter((l) => l.minutes <= (chosen?.limits.maxMinutes ?? 24 * 60))
	);
	$effect(() => {
		if (!chosen) return;
		if (!chosen.limits.interact) click = false;
		if (!chosen.limits.scribe) scribe = false;
		if (lengths.length && !lengths.some((l) => l.minutes === minutes))
			minutes = lengths[lengths.length - 1].minutes;
	});
	const asked = $derived(
		!chosen ? [] : who === 'everyone' ? chosen.people : chosen.people.filter((p) => picked[p.id])
	);
	const ends = (m: number) =>
		new Date(Date.now() + m * 60_000).toLocaleString([], {
			weekday: 'long',
			hour: '2-digit',
			minute: '2-digit'
		});
	const at = (iso: string | null) =>
		iso
			? new Date(iso).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })
			: '';

	async function request() {
		if (!sheet || !chosen || !asked.length || busy) return;
		busy = true;
		failure = '';
		// Opened by the click, so the browser lets it: Fleetyard's passkey page goes in it.
		const tab = window.open('', '_blank');
		const got = await fleetFeedback.ask(
			token,
			{
				task: sheet.task.id,
				fleet,
				reviewers: who === 'everyone' ? 'everyone' : asked.map((p) => p.id),
				minutes,
				lookOnly: !click,
				scribe,
				note
			},
			tab
		);
		busy = false;
		if (!got.ok) {
			failure = got.error;
			return;
		}
		fleetFeedback.sheet = { kind: 'manage', task: sheet.task };
	}

	async function act(
		r: PreviewReview,
		body: Parameters<typeof fleetFeedback.act>[2]
	): Promise<void> {
		busy = true;
		failure = '';
		const got = await fleetFeedback.act(r.id, token, body);
		busy = false;
		if (!got.ok) failure = got.error;
	}

	async function copyLink(url: string) {
		try {
			await navigator.clipboard.writeText(url);
			copied = true;
			setTimeout(() => (copied = false), 1500);
		} catch {
			// The browser refused the clipboard.
		}
	}

	const stateLine = (r: PreviewReview, x: PreviewReview['reviewers'][number]) => {
		if (x.state === 'removed') return 'Removed: can’t open it';
		if (x.state === 'sent')
			return `Sent: ${x.verdict === 'approve' ? 'approves' : 'requests changes'}`;
		if (x.state === 'opened') return `Opened it ${at(x.openedAt)}`;
		return r.state === 'pending' ? 'Asked once you confirm' : 'Asked: hasn’t opened it yet';
	};

	const legend = 'font-mono text-[10.5px] tracking-[0.14em] text-muted-foreground uppercase';
	const choice =
		'flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2 text-sm hover:bg-muted has-[:checked]:border-sea/60 has-[:checked]:bg-sea/5';
</script>

<Dialog.Root
	open={sheet !== null}
	onOpenChange={(o) => {
		if (!o) fleetFeedback.sheet = null;
	}}
>
	<Dialog.Content
		class="max-h-[92dvh] overflow-y-auto sm:max-w-xl"
		data-fleet-feedback-sheet={sheet?.kind ?? ''}
	>
		{#if sheet}
			<Dialog.Header>
				<p class={legend}>Live preview</p>
				<Dialog.Title class="font-title text-2xl font-normal">
					{manage
						? review?.state === 'pending'
							? 'Waiting for your passkey'
							: review && reviewLive(review)
								? 'Out for fleet feedback'
								: 'Fleet feedback'
						: 'Request feedback from fleet'}
				</Dialog.Title>
				<Dialog.Description class="truncate">
					{sheet.task.title} ·
					<span class="font-mono text-xs">{sheet.task.url.replace(/^https?:\/\//, '')}</span>
					· relayed from this computer
				</Dialog.Description>
			</Dialog.Header>

			{#if manage && review}
				{@const live = reviewLive(review)}
				{#if review.state === 'pending'}
					<div
						class="rounded-lg border border-gold/50 bg-gold/10 px-3 py-2.5 text-sm"
						role="status"
					>
						<b>Confirm it with your passkey on Fleetyard.</b>
						<p class="mt-1 text-xs text-muted-foreground">
							Nobody hears of it or can open it until you do. This updates by itself once you have.
						</p>
						{#if review.confirm}
							<a
								href={review.confirm}
								target="_blank"
								rel="noopener"
								class="mt-2 inline-flex h-8 items-center rounded-md border bg-card px-3 text-xs font-medium hover:bg-muted"
								>Open the passkey page ↗</a
							>
						{/if}
					</div>
				{:else if live}
					<div
						class="rounded-lg border border-teal/45 bg-teal/10 px-3 py-2.5 text-sm"
						role="status"
					>
						<b>Live on Fleetyard</b> until {at(review.expiresAt)}.
						<p class="mt-0.5 text-xs text-muted-foreground">
							Only while this computer is awake and Wheelhouse is running.
						</p>
						<button
							type="button"
							class="mt-2 inline-flex h-8 cursor-pointer items-center rounded-md border bg-card px-3 text-xs font-medium hover:bg-muted disabled:opacity-50"
							disabled={busy}
							onclick={() => act(review, { action: 'extend', minutes: 24 * 60 })}
							>Keep it open 24 hours from now</button
						>
					</div>
				{:else}
					<p class="text-sm text-muted-foreground">
						{review.closeReason ? CLOSE_WORDS[review.closeReason] : 'It ended'}{review.closedAt
							? ` ${at(review.closedAt)}`
							: ''}. Verdicts that came back stay here.
					</p>
				{/if}

				<section class="space-y-1.5" aria-label="Reviewers">
					<p class={legend}>Reviewers · {review.fleet.name}</p>
					<ul class="divide-y rounded-lg border">
						{#each review.reviewers as x (x.id)}
							<li class="flex items-center gap-3 px-3 py-2 text-sm" data-reviewer={x.id}>
								<span
									class="grid size-7 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold"
									aria-hidden="true">{x.name.slice(0, 1)}</span
								>
								<span class="min-w-0 flex-1">
									<b class="block truncate font-medium">{x.name}</b>
									<span
										class="block text-xs {x.state === 'opened'
											? 'text-teal'
											: 'text-muted-foreground'}">{stateLine(review, x)}</span
									>
								</span>
								{#if live && x.state !== 'removed'}
									<button
										type="button"
										class="h-7 cursor-pointer rounded-md px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
										disabled={busy}
										onclick={() => act(review, { action: 'remove', reviewer: x.id })}
										title="They can’t open it any more; anything they had open closes now"
										>Remove</button
									>
								{/if}
							</li>
						{/each}
					</ul>
				</section>

				{#if review.verdicts.length}
					<section class="space-y-1.5" aria-label="Verdicts">
						<p class={legend}>Verdicts · shown to you first</p>
						<FleetVerdicts {review} />
					</section>
				{/if}

				{#if review.url}
					<section class="space-y-1.5">
						<p class={legend}>Link on Fleetyard</p>
						<div class="flex gap-2">
							<input
								class="h-8 min-w-0 flex-1 rounded-md border bg-card px-2 font-mono text-xs"
								readonly
								value={review.url}
							/>
							<button
								type="button"
								class="inline-flex h-8 cursor-pointer items-center gap-1 rounded-md border px-2.5 text-xs hover:bg-muted"
								onclick={() => copyLink(review.url!)}
								><Copy class="size-3.5" aria-hidden="true" />{copied ? 'Copied' : 'Copy'}</button
							>
						</div>
						<p class="text-xs text-muted-foreground">
							Opens only for the reviewers above, signed in to Fleetyard.
						</p>
					</section>
				{/if}

				<p class="text-xs text-muted-foreground">
					Live review{review.lookOnly ? ' · look only' : ' · click and type'}{review.scribe
						? ' · live discussion with the scribe'
						: ' · no scribe'}{review.note ? ` · “${review.note}”` : ''}
				</p>

				{#if failure}<p class="text-sm text-danger" role="alert">{failure}</p>{/if}

				{#if live || review.state === 'pending'}
					{#if confirmStop}
						<div
							class="rounded-lg border border-danger/40 bg-danger/5 px-3 py-2.5 text-sm"
							role="alertdialog"
							aria-label="Stop sharing now?"
						>
							<b>Stop sharing now?</b>
							<p class="mt-1 text-xs text-muted-foreground">
								The relay closes at once, and {names(
									review.reviewers.filter((x) => x.state !== 'removed').map((x) => x.name)
								) || 'your reviewers'} can’t open it any more. Verdicts already sent stay with you.
							</p>
							<div class="mt-2 flex gap-2">
								<button
									type="button"
									class="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md bg-danger px-3 text-xs font-semibold text-white hover:bg-danger/90 disabled:opacity-50"
									disabled={busy}
									onclick={async () => {
										await act(review, { action: 'stop' });
										confirmStop = false;
									}}
									data-fleet-feedback-stop-now>Stop sharing now</button
								>
								<button
									type="button"
									class="h-8 cursor-pointer rounded-md px-3 text-xs hover:bg-muted"
									onclick={() => (confirmStop = false)}>Keep sharing</button
								>
							</div>
						</div>
					{:else}
						<Dialog.Footer>
							<button
								type="button"
								class="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md border border-danger/40 px-3 text-sm text-danger hover:bg-danger/5"
								onclick={() => (confirmStop = true)}
								data-fleet-feedback-stop
								><Square class="size-3.5" aria-hidden="true" />Stop sharing</button
							>
						</Dialog.Footer>
					{/if}
				{:else}
					<Dialog.Footer>
						<button
							type="button"
							class="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/85"
							onclick={() => (fleetFeedback.sheet = { kind: 'request', task: sheet.task })}
							>Ask again…</button
						>
					</Dialog.Footer>
				{/if}
			{:else if !people}
				<p class="flex items-center gap-2 text-sm text-muted-foreground">
					<LoaderCircle class="size-4 animate-spin" aria-hidden="true" />Asking Fleetyard who is in
					your fleets…
				</p>
			{:else if !people.fleets.length}
				<p class="text-sm text-muted-foreground">
					{people.message ?? 'This Mac is in no team fleet with other people yet.'}
				</p>
			{:else}
				<form
					class="space-y-4"
					onsubmit={(e) => {
						e.preventDefault();
						void request();
					}}
					data-fleet-feedback-request
				>
					{#if people.fleets.length > 1}
						<fieldset class="space-y-1.5">
							<legend class={legend}>Fleet</legend>
							<select class="h-9 w-full rounded-md border bg-card px-2 text-sm" bind:value={fleet}>
								{#each people.fleets as f (f.slug)}
									<option value={f.slug}>{f.name} · {f.people.length + 1} people</option>
								{/each}
							</select>
						</fieldset>
					{/if}

					<fieldset class="space-y-1.5">
						<legend class={legend}>Who reviews{chosen ? ` · ${chosen.name}` : ''}</legend>
						<label class={choice}>
							<input
								type="radio"
								class="mt-1 accent-[var(--sea)]"
								bind:group={who}
								value="people"
							/>
							<span>
								<b class="block font-medium">People I pick</b>
								<span class="text-xs text-muted-foreground"
									>Only they get a notification and can open it.</span
								>
							</span>
						</label>
						{#if who === 'people' && chosen}
							<div class="grid gap-1 pl-7 sm:grid-cols-2" data-fleet-feedback-people>
								{#each chosen.people as p (p.id)}
									<label
										class="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted"
									>
										<input
											type="checkbox"
											class="accent-[var(--sea)]"
											bind:checked={picked[p.id]}
										/>
										<span class="min-w-0 truncate"
											>{p.name}{#if p.login}<span class="text-xs text-muted-foreground">
													· @{p.login}</span
												>{/if}</span
										>
									</label>
								{:else}
									<p class="text-xs text-muted-foreground">Nobody else is in {chosen.name} yet.</p>
								{/each}
							</div>
						{/if}
						<label class={choice}>
							<input
								type="radio"
								class="mt-1 accent-[var(--sea)]"
								bind:group={who}
								value="everyone"
							/>
							<span>
								<b class="block font-medium">Everyone in {chosen?.name ?? 'the fleet'}</b>
								<span class="text-xs text-muted-foreground"
									>All {chosen?.people.length ?? 0} other members get a notification.</span
								>
							</span>
						</label>
					</fieldset>

					<fieldset class="space-y-1.5">
						<legend class={legend}>What they can do</legend>
						<p class="rounded-md border px-3 py-2 text-sm">
							<b class="block font-medium">Your live review, as you use it</b>
							<span class="text-xs text-muted-foreground"
								>The same page and panel: notes, pointing, marked areas, screenshots and the
								feedback pack.</span
							>
						</p>
						<label class={choice}>
							<input
								type="checkbox"
								class="mt-1 accent-[var(--sea)]"
								disabled={!chosen?.limits.interact}
								bind:checked={click}
							/>
							<span>
								<b class="block font-medium">Click and type in the app</b>
								<span class="text-xs text-muted-foreground"
									>{click
										? 'They use the live app, as if on this computer.'
										: 'Off: they can scroll and look; clicks and typing are blocked.'}</span
								>
							</span>
						</label>
						<label class={choice}>
							<input
								type="checkbox"
								class="mt-1 accent-[var(--sea)]"
								disabled={!chosen?.limits.scribe}
								bind:checked={scribe}
							/>
							<span>
								<b class="block font-medium">Live discussion with the scribe</b>
								<span class="text-xs text-muted-foreground"
									>{scribe
										? 'They talk and ask; the scribe answers and takes notes. It runs on this computer, on your model allowance.'
										: 'Off: they write notes, point and mark; no scribe.'}</span
								>
							</span>
						</label>
					</fieldset>

					<fieldset class="space-y-1.5">
						<legend class={legend}>How long</legend>
						<div class="inline-flex overflow-hidden rounded-md border text-sm" role="group">
							{#each lengths as l (l.minutes)}
								<button
									type="button"
									class="cursor-pointer px-3 py-1.5 {minutes === l.minutes
										? 'bg-sea/15 font-semibold text-sea'
										: 'hover:bg-muted'}"
									aria-pressed={minutes === l.minutes}
									onclick={() => (minutes = l.minutes)}>{l.label}</button
								>
							{/each}
						</div>
						<p class="text-xs text-muted-foreground">
							Ends {ends(minutes)} once you confirm it, or sooner if you stop it or the task lands.
						</p>
					</fieldset>

					<fieldset class="space-y-1.5">
						<legend class={legend}>A note for reviewers</legend>
						<textarea
							class="block w-full resize-none rounded-md border bg-card px-2.5 py-2 text-sm"
							rows="3"
							maxlength="1000"
							placeholder="What to look at, what you are unsure about…"
							bind:value={note}></textarea>
					</fieldset>

					<section class="space-y-1.5" aria-label="Who can open it, plainly">
						<p class={legend}>Who can open it, plainly</p>
						<ul class="space-y-1.5 rounded-lg border bg-card px-3 py-2.5 text-sm">
							<li class="flex gap-2">
								<Check class="mt-0.5 size-4 shrink-0 text-teal" aria-hidden="true" />
								<span
									>Only {asked.length ? names(asked.map((p) => p.name)) : 'the people you pick'}
									can open it, signed in to Fleetyard as members of {chosen?.name}. A forwarded link
									opens nothing for anyone else.</span
								>
							</li>
							<li class="flex gap-2">
								<Check class="mt-0.5 size-4 shrink-0 text-teal" aria-hidden="true" />
								<span
									>They get Wheelhouse’s own live review of this preview, relayed from this computer
									through your fleet’s gateway, and nothing else of this computer. Their sessions,
									notes and screenshots are kept here. Fleetyard keeps who was asked and each
									verdict with its summary.</span
								>
							</li>
							{#if click}
								<li class="flex gap-2">
									<TriangleAlert class="mt-0.5 size-4 shrink-0 text-gold" aria-hidden="true" />
									<span
										>Reviewers can click and type as whoever the app is signed in as. Don’t share a
										preview signed in to real accounts or using live payment keys.</span
									>
								</li>
							{/if}
							<li class="flex gap-2">
								<Check class="mt-0.5 size-4 shrink-0 text-teal" aria-hidden="true" />
								<span
									>You confirm it with your passkey on Fleetyard first. It ends {ends(minutes)}, or
									the moment you stop it; stopping cuts the relay at once.</span
								>
							</li>
						</ul>
					</section>

					{#if chosen && !chosen.mayAsk}
						<p class="text-sm text-danger" role="alert">
							{chosen.why ?? `You can’t ask ${chosen.name} for feedback.`}
						</p>
					{/if}
					{#if failure}<p class="text-sm text-danger" role="alert">{failure}</p>{/if}

					<Dialog.Footer class="items-center">
						<span class="mr-auto text-xs text-muted-foreground"
							>{asked.length
								? `${asked.length} ${asked.length === 1 ? 'person gets' : 'people get'} a notification`
								: 'Pick at least one person'}</span
						>
						<button
							class="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md bg-primary px-3.5 text-sm font-semibold text-primary-foreground hover:bg-primary/85 disabled:opacity-50"
							disabled={!asked.length || busy || chosen?.mayAsk === false}
							data-fleet-feedback-send
							>{#if busy}<LoaderCircle class="size-4 animate-spin" aria-hidden="true" />{:else}<Send
									class="size-4"
									aria-hidden="true"
								/>{/if}Request feedback</button
						>
					</Dialog.Footer>
				</form>
			{/if}
		{/if}
	</Dialog.Content>
</Dialog.Root>
