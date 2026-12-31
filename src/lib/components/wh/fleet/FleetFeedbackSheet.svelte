<script lang="ts">
	import { page } from '$app/state';
	import {
		ChevronDown,
		ChevronUp,
		Copy,
		LoaderCircle,
		Send,
		Square,
		UserPlus
	} from '@lucide/svelte';
	import * as Dialog from '$lib/components/ui/dialog';
	import { fleetFeedback, type FleetPeople } from '$lib/client/fleetfeedback.svelte';
	import { selectedFleet } from '$lib/client/fleets';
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
	 * - **Request** (*Ask the fleet to review*, as on a PR): who reviews (anyone in the fleet,
	 *   or one teammate) and an optional note, then Send. Live access, the scribe and how long
	 *   are on, on and 24 hours unless changed under More. With nobody else in the fleet it
	 *   offers Invite a teammate instead. Fleetyard then asks for the captain's passkey on a
	 *   page of its own. It asks the fleet selected in the header, never which; with none of
	 *   the captain's selected, it says so. The sheet fits the window: the form scrolls and Send
	 *   stays in view.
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
	/** Who reviews: everyone in the fleet, or one teammate's id. */
	let to = $state('everyone');
	/** The settings behind More: live access, the scribe, how long. */
	let more = $state(false);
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
		void fleetFeedback.loadPeople().then((p) => (people = p));
	});
	$effect(() => {
		if (!sheet) confirmStop = false;
	});

	/** The fleet selected in the header, while it is one this Mac can ask. */
	const chosen = $derived(people?.fleets.find((f) => f.slug === selectedFleet()) ?? null);
	const fleet = $derived(chosen?.slug ?? '');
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
		!chosen ? [] : to === 'everyone' ? chosen.people : chosen.people.filter((p) => p.id === to)
	);
	$effect(() => {
		if (to !== 'everyone' && chosen && !chosen.people.some((p) => p.id === to)) to = 'everyone';
	});
	const settingsLine = $derived(
		[
			click ? 'click and type' : 'look only',
			scribe ? 'scribe on' : 'no scribe',
			lengths.find((l) => l.minutes === minutes)?.label ?? ''
		]
			.filter(Boolean)
			.join(' · ')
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
				reviewers: to === 'everyone' ? 'everyone' : asked.map((p) => p.id),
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
</script>

<Dialog.Root
	open={sheet !== null}
	onOpenChange={(o) => {
		if (!o) fleetFeedback.sheet = null;
	}}
>
	<Dialog.Content
		class="flex max-h-[calc(100dvh_-_2rem)] min-w-0 flex-col gap-4 {sheet?.kind === 'manage'
			? 'overflow-y-auto'
			: 'overflow-hidden'} sm:max-w-lg"
		data-fleet-feedback-sheet={sheet?.kind ?? ''}
	>
		{#if sheet}
			<Dialog.Header class="min-w-0 shrink-0 pr-8">
				<p class={legend}>Live preview</p>
				<Dialog.Title class="font-title text-2xl font-normal">
					{manage
						? review?.state === 'pending'
							? 'Waiting for your passkey'
							: review && reviewLive(review)
								? 'Out for fleet feedback'
								: 'Fleet feedback'
						: 'Ask the fleet to review'}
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
			{:else if !chosen}
				<p class="text-sm text-muted-foreground" data-fleet-feedback-unselected>
					Select {people.fleets.length === 1 ? people.fleets[0].name : 'a fleet'} in the header’s Fleet
					switcher, and its people can be asked here.
				</p>
			{:else if !chosen.people.length}
				<div class="space-y-3 text-sm" data-fleet-feedback-invite>
					<p class="text-muted-foreground">
						Nobody else is in {chosen.name} yet. Invite a teammate, and once they’re in you can ask them
						to review.
					</p>
					<a
						href="/fleet/people"
						class="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3.5 text-sm font-semibold text-primary-foreground hover:bg-primary/85"
						onclick={() => (fleetFeedback.sheet = null)}
						><UserPlus class="size-4" aria-hidden="true" />Invite a teammate</a
					>
				</div>
			{:else}
				<form
					class="flex min-h-0 flex-1 flex-col gap-4"
					onsubmit={(e) => {
						e.preventDefault();
						void request();
					}}
					data-fleet-feedback-request
				>
					<div class="-mx-6 min-h-0 flex-1 space-y-4 overflow-y-auto px-6">
						<label class="block space-y-1.5">
							<span class={legend}>Who reviews it</span>
							<select
								class="h-9 w-full min-w-0 rounded-md border bg-card px-2 text-sm"
								bind:value={to}
								data-fleet-feedback-to
							>
								<option value="everyone">Anyone in {chosen?.name ?? 'the fleet'}</option>
								{#each chosen?.people ?? [] as p (p.id)}
									<option value={p.id}>{p.name}</option>
								{/each}
							</select>
						</label>

						<label class="block space-y-1.5">
							<span class={legend}>A note (optional)</span>
							<textarea
								class="block w-full resize-none rounded-md border bg-card px-2.5 py-2 text-sm"
								rows="3"
								maxlength="1000"
								placeholder="What to look at, what you are unsure about…"
								bind:value={note}></textarea>
						</label>

						<button
							type="button"
							class="inline-flex cursor-pointer items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
							aria-expanded={more}
							onclick={() => (more = !more)}
							data-fleet-feedback-more
							>{#if more}<ChevronUp class="size-3.5" aria-hidden="true" />{:else}<ChevronDown
									class="size-3.5"
									aria-hidden="true"
								/>{/if}More{more ? '' : `: ${settingsLine}`}</button
						>

						{#if more}
							<div class="space-y-3 rounded-lg border px-3 py-3" data-fleet-feedback-settings>
								<label class="flex items-start gap-2.5 text-sm">
									<input
										type="checkbox"
										class="mt-1 accent-[var(--sea)]"
										disabled={!chosen?.limits.interact}
										bind:checked={click}
									/>
									<span>
										<b class="block font-medium">Click and type in the app</b>
										<span class="text-xs text-muted-foreground"
											>Reviewers act as whoever the app is signed in as: don’t share one signed in
											to real accounts.</span
										>
									</span>
								</label>
								<label class="flex items-start gap-2.5 text-sm">
									<input
										type="checkbox"
										class="mt-1 accent-[var(--sea)]"
										disabled={!chosen?.limits.scribe}
										bind:checked={scribe}
									/>
									<span>
										<b class="block font-medium">Live discussion with the scribe</b>
										<span class="text-xs text-muted-foreground"
											>Runs on this computer, on your model allowance.</span
										>
									</span>
								</label>
								<div class="space-y-1.5">
									<span class={legend}>How long</span>
									<div class="flex flex-wrap gap-1 text-sm" role="group" aria-label="How long">
										{#each lengths as l (l.minutes)}
											<button
												type="button"
												class="cursor-pointer rounded-md border px-2.5 py-1 {minutes === l.minutes
													? 'border-sea/60 bg-sea/15 font-semibold text-sea'
													: 'hover:bg-muted'}"
												aria-pressed={minutes === l.minutes}
												onclick={() => (minutes = l.minutes)}>{l.label}</button
											>
										{/each}
									</div>
								</div>
							</div>
						{/if}

						<p class="text-xs text-muted-foreground">
							Only {asked.length === 1 ? asked[0].name : `people in ${chosen?.name ?? 'the fleet'}`}
							can open it, signed in to Fleetyard. You confirm it with your passkey first; it ends
							{ends(minutes)}, or when you stop it.
						</p>

						{#if chosen && !chosen.mayAsk}
							<p class="text-sm text-danger" role="alert">
								{chosen.why ?? `You can’t ask ${chosen.name} for feedback.`}
							</p>
						{/if}
						{#if failure}<p class="text-sm text-danger" role="alert">{failure}</p>{/if}
					</div>

					<div class="flex shrink-0 justify-end border-t pt-4">
						<button
							class="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md bg-primary px-3.5 text-sm font-semibold text-primary-foreground hover:bg-primary/85 disabled:opacity-50"
							disabled={!asked.length || busy || chosen?.mayAsk === false}
							data-fleet-feedback-send
							>{#if busy}<LoaderCircle class="size-4 animate-spin" aria-hidden="true" />{:else}<Send
									class="size-4"
									aria-hidden="true"
								/>{/if}Send</button
						>
					</div>
				</form>
			{/if}
		{/if}
	</Dialog.Content>
</Dialog.Root>
