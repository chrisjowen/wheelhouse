<script lang="ts">
	/**
	 * A fleet notification in the chat's Fleet thread (lib/notifications.ts), drawn as
	 * Health's Soundings cards are: a coloured edge for its kind, who (or what) sent it and
	 * the kind's words, the title and body, the PR or task it is about, and its actions.
	 * **Hand to Firstmate** sends Firstmate a note about it; the card then follows that
	 * note, and names the task Firstmate started once its reply names one. **Reply** sends
	 * the sender a note back, from any card a person sent (one from an event source or this
	 * computer says there is no one to reply to), and the card keeps what was replied. The
	 * **×** dismisses it: it is handled and leaves the thread, with Undo, and Bring back
	 * undoes it later, on every device, since Fleetyard keeps each person's state.
	 */
	import {
		ArrowRight,
		CircleCheck,
		ExternalLink,
		GitPullRequest,
		GitBranch,
		Radio,
		Reply,
		Send,
		Undo2,
		Webhook
	} from '@lucide/svelte';
	import { tick } from 'svelte';
	import { askStatus } from '$lib/chat/soundings';
	import {
		handToFirstmate,
		sendNotification,
		setNotifyState
	} from '$lib/client/notifications.svelte';
	import {
		isGone,
		replyTarget,
		senderOf,
		startedTask,
		wordsOf,
		type FleetNotification
	} from '$lib/notifications';
	import type { BridgeMessage, TaskSummary } from '$lib/types';
	import AskLine from './AskLine.svelte';
	import FleetVerdicts from '$lib/components/wh/fleet/FleetVerdicts.svelte';
	import { fleetFeedback } from '$lib/client/fleetfeedback.svelte';
	import { fleetReplies, replyAsk, undo } from '$lib/client/dismiss.svelte';
	import CloseButton from '$lib/components/wh/CloseButton.svelte';
	import VerdictView from '$lib/components/wh/fleet/VerdictView.svelte';
	import { accept, applyWithFirstmate, decline, reviewHref } from '$lib/client/reviewloop';

	let {
		n,
		now,
		token = '',
		message = null,
		tasks = [],
		onTask
	}: {
		n: FleetNotification;
		now: number;
		token?: string;
		/** The Hand to Firstmate note about it, from Wheelhouse's record of what it sent. */
		message?: BridgeMessage | null;
		/** The fleet's tasks, to name the one Firstmate started from it. */
		tasks?: Pick<TaskSummary, 'id' | 'title' | 'shortTitle'>[];
		/** Focuses the conversation on a task. */
		onTask?: (id: string) => void;
	} = $props();

	const who = $derived(senderOf(n));
	const words = $derived(wordsOf(n));
	const gone = $derived(isGone(n, now));
	const expired = $derived(n.state === 'expired' || (n.state === 'open' && gone));
	const handed = $derived(n.state === 'handed_to_firstmate');
	const status = $derived(message ? askStatus(message, now) : null);

	const EDGE: Record<string, string> = {
		sea: 'border-l-sea',
		gold: 'border-l-gold',
		warning: 'border-l-warning',
		danger: 'border-l-danger',
		teal: 'border-l-teal',
		muted: 'border-l-muted-foreground/50'
	};
	const CHIP: Record<string, string> = {
		sea: 'bg-sea/10 text-sea',
		gold: 'bg-gold/10 text-gold',
		warning: 'bg-warning/10 text-warning',
		danger: 'bg-danger/10 text-danger',
		teal: 'bg-teal/10 text-teal',
		muted: 'bg-muted text-muted-foreground'
	};
	const VIA: Record<string, string> = {
		rule: 'by their alert',
		default: 'by their Fleet alerts’ default',
		passage: 'by a passage step',
		manual: 'by hand',
		slash: 'with /notify'
	};
	const how = $derived(
		n.source.rule ? `${VIA[n.source.via] ?? ''} “${n.source.rule.name}”` : (VIA[n.source.via] ?? '')
	);

	let busy = $state(false);
	let error = $state<string | null>(null);
	let replying = $state(false);
	let replyText = $state('');
	const target = $derived(replyTarget(n));
	const replies = $derived(fleetReplies.of(n.id));
	let box = $state<HTMLTextAreaElement>();
	let card = $state<HTMLElement>();
	async function openReply() {
		replying = true;
		await tick();
		box?.focus();
	}
	// The bell's Reply on this notification's alert: open the box here, in view.
	$effect(() => {
		if (replyAsk.id !== n.id || !target.ok) return;
		replyAsk.id = null;
		card?.scrollIntoView({ block: 'center' });
		void openReply();
	});

	async function act(fn: () => Promise<{ ok: boolean; error?: string }>) {
		if (busy) return;
		busy = true;
		error = null;
		const r = await fn();
		busy = false;
		if (!r.ok) error = (r as { error: string }).error;
	}
	const hand = () => act(() => handToFirstmate(n, token));
	const dismiss = (back = false) =>
		act(async () => {
			const r = await setNotifyState(n, back ? 'open' : 'dismissed', token);
			if (r.ok && !back)
				undo.show(`Dismissed: ${n.title}`, () => void setNotifyState(n, 'open', token));
			return r;
		});
	async function sendReply() {
		const text = replyText.trim();
		if (!text || !target.ok) return;
		const login = target.login;
		await act(async () => {
			const r = await sendNotification(
				{
					fleet: n.fleet,
					kind: 'note',
					to: { people: [login] },
					title: text.length > 120 ? `${text.slice(0, 117)}…` : text,
					body: text.length > 120 ? text : '',
					about: n.about.task || n.about.pr ? { ...n.about, yours: undefined } : undefined,
					via: 'manual',
					re: n.id
				},
				token
			);
			if (r.ok) {
				fleetReplies.add(n.id, text);
				replyText = '';
				replying = false;
			}
			return r;
		});
	}

	// Firstmate's reply names the task it started: the card says so, and Fleetyard keeps it.
	const started = $derived(
		handed && !n.task && message?.reply ? startedTask(message.reply.body, tasks) : null
	);
	let linked = $state(false);
	$effect(() => {
		if (!started || linked) return;
		linked = true;
		void setNotifyState(n, 'handed_to_firstmate', token, {
			id: started.id,
			title: started.shortTitle || started.title
		});
	});
	const task = $derived(
		n.task ?? (started ? { id: started.id, title: started.shortTitle || started.title } : null)
	);

	/*
	 * Request feedback from fleet (lib/fleetreview.ts). A reviewer's `review` card opens the
	 * live review on Fleetyard, and what they send goes to whoever asked, never to their own
	 * Firstmate: no Hand to Firstmate. The asker's `verdict` card shows the verdict as it was
	 * kept on this computer, with Pass to Firstmate, which sends the pack in the reviewer's name.
	 */
	const asked = $derived(n.kind === 'review' && !!n.about.previewReview);
	const verdict = $derived(
		n.kind === 'verdict' && n.about.previewReview && n.review ? n.review : null
	);
	/*
	 * The fleet review loop (lib/reviewrequests.ts). A request card's Accept takes it and sends
	 * the captain's first mate to make a first pass, whose draft they finish on Fleet → Reviews;
	 * a verdict card's Let my first mate apply this sends it the teammate's points. Both stand in
	 * for Hand to Firstmate, whose note would carry none of it.
	 */
	const loopAsk = $derived(
		n.kind === 'review' && n.about.reviewRequest ? n.about.reviewRequest : null
	);
	const loopVerdict = $derived(n.kind === 'verdict' && n.prReview ? n.prReview : null);
	const actions = $derived(
		asked || verdict || loopAsk || loopVerdict
			? n.actions.filter((a) => a.kind !== 'hand_to_firstmate')
			: n.actions
	);
	const takeIt = () =>
		act(async () => {
			try {
				await accept(n.fleet, loopAsk!.id, token);
			} catch (e) {
				return { ok: false, error: (e as Error).message };
			}
			return setNotifyState(n, 'handed_to_firstmate', token);
		});
	const passIt = () =>
		act(async () => {
			try {
				await decline(n.fleet, loopAsk!.id, token);
			} catch (e) {
				return { ok: false, error: (e as Error).message };
			}
			return setNotifyState(n, 'dismissed', token);
		});
	const applyIt = () =>
		act(async () => {
			try {
				await applyWithFirstmate(n.fleet, loopVerdict!.request, n.about.task?.id ?? null, token);
			} catch (e) {
				return { ok: false, error: (e as Error).message };
			}
			return setNotifyState(n, 'handed_to_firstmate', token);
		});
	$effect(() => {
		if (verdict && n.about.task) void fleetFeedback.load(n.about.task.id, token);
	});
	const kept = $derived.by(() => {
		if (!verdict || !n.about.previewReview) return null;
		const id = n.about.previewReview.id;
		for (const list of Object.values(fleetFeedback.reviews)) {
			const r = list.find((x) => x.id === id);
			if (r) return r;
		}
		return null;
	});

	const time = (at: number) => {
		const d = new Date(at);
		return now - at < 20 * 3600_000
			? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
			: d.toLocaleDateString([], { day: 'numeric', month: 'short' });
	};
	const initial = $derived(who.name.slice(0, 1).toUpperCase());
</script>

<article
	bind:this={card}
	class="flex flex-col items-start"
	aria-label="{who.name}, {words.chip}: {n.title}"
	data-fleet-card={n.id}
	data-fleet-kind={n.kind}
	data-fleet-state={expired ? 'expired' : n.state}
>
	<div
		class="w-full max-w-[40rem] rounded-lg border border-l-[3px] bg-card px-4 py-3 text-left {EDGE[
			words.tone
		]} {gone ? 'opacity-70' : ''}"
	>
		<header class="flex flex-wrap items-center gap-x-2 gap-y-1">
			{#if who.type === 'source'}
				<span
					class="flex size-6 shrink-0 items-center justify-center rounded-full border bg-muted text-muted-foreground"
					aria-hidden="true"
					>{#if n.source.source?.preset === 'github'}<GitBranch class="size-3.5" />{:else}<Webhook
							class="size-3.5"
						/>{/if}</span
				>
			{:else}
				<span
					class="flex size-6 shrink-0 items-center justify-center rounded-full bg-sea/15 text-xs font-semibold text-sea"
					aria-hidden="true">{initial}</span
				>
			{/if}
			<span class="text-sm font-semibold">{who.name}</span>
			{#if who.sub}<span class="font-mono text-[0.7rem] text-muted-foreground">{who.sub}</span>{/if}
			<span
				class="rounded px-1.5 text-xs leading-[1.15rem] font-medium {CHIP[words.tone]}"
				data-fleet-chip>{words.chip}</span
			>
			{#if n.test}<span class="rounded border px-1 text-[0.65rem] text-muted-foreground"
					>sample</span
				>{/if}
			<time class="text-xs text-muted-foreground" datetime={new Date(n.at).toISOString()}
				>{time(n.at)}</time
			>
			{#if n.state === 'dismissed'}
				<button
					type="button"
					class="ml-auto flex min-h-8 cursor-pointer items-center gap-1 rounded px-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground max-md:min-h-11"
					data-fleet-undismiss
					onclick={() => dismiss(true)}
					><Undo2 class="size-3" aria-hidden="true" />Bring back</button
				>
			{:else if !expired}
				<CloseButton
					label="Dismiss: {n.title}"
					title="Dismiss: it is handled, and leaves the Fleet thread (Undo, or Show handled, brings it back)"
					class="-my-1 -mr-2 ml-auto"
					onclose={() => dismiss()}
					data-fleet-dismiss
				/>
			{:else}
				<span class="ml-auto text-xs text-muted-foreground">Expired</span>
			{/if}
		</header>
		<p class="mt-1.5 text-[0.95rem] leading-snug font-medium">{n.title}</p>
		{#if n.body}<p class="mt-1 text-sm leading-relaxed whitespace-pre-line text-foreground/85">
				{n.body}
			</p>{/if}
		{#if n.about.pr || n.about.task}
			<p class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
				{#if n.about.pr}
					<a
						href={n.about.pr.url}
						target="_blank"
						rel="noreferrer"
						class="flex min-w-0 items-center gap-1 text-sea hover:underline"
						><GitPullRequest class="size-3.5 shrink-0" aria-hidden="true" /><span class="truncate"
							>{n.about.pr.repo}#{n.about.pr.number}</span
						></a
					>
				{/if}
				{#if n.about.task}
					{#if n.about.yours && onTask}
						<button
							type="button"
							class="cursor-pointer hover:text-foreground hover:underline"
							onclick={() => onTask?.(n.about.task!.id)}
							>About your task {n.about.task.title}</button
						>
					{:else}
						<span
							>{n.about.task.title}{#if n.about.task.project}<span class="font-mono">
									· {n.about.task.project}</span
								>{/if}</span
						>
					{/if}
				{/if}
			</p>
		{/if}

		<div class="mt-2.5 border-t pt-2.5" data-fleet-actions>
			{#if loopVerdict}
				<div class="mb-2"><VerdictView verdict={{ ...loopVerdict, prUrl: n.about.pr?.url }} /></div>
			{/if}
			{#if handed && (loopAsk || loopVerdict)}
				<p
					class="flex flex-wrap items-center gap-1.5 text-xs font-medium text-teal"
					data-fleet-handed
				>
					<CircleCheck class="size-3.5" aria-hidden="true" />{#if loopAsk}Accepted. Your first mate
						is making a first pass on the diff.
						<a
							href={reviewHref(loopAsk.id)}
							class="flex items-center gap-1 text-foreground hover:underline"
							data-fleet-review-open
							>Open your review<ArrowRight class="size-3" aria-hidden="true" /></a
						>{:else}Handed to your first mate to apply. It tells {who.name} when it is done.{/if}
				</p>
			{:else if handed}
				<p
					class="flex flex-wrap items-center gap-1.5 text-xs font-medium text-teal"
					data-fleet-handed
				>
					<CircleCheck class="size-3.5" aria-hidden="true" />Handed to Firstmate{#if task}
						<span class="text-muted-foreground">·</span>
						{#if onTask}
							<button
								type="button"
								class="flex cursor-pointer items-center gap-1 text-foreground hover:underline"
								data-fleet-task={task.id}
								onclick={() => onTask?.(task.id)}
								>Task: {task.title}<ArrowRight class="size-3" aria-hidden="true" /></button
							>
						{:else}<span class="text-foreground">Task: {task.title}</span>{/if}
					{/if}
				</p>
				{#if status && !task}<div class="mt-1.5"><AskLine {status} /></div>{/if}
			{:else if !gone}
				{#if asked}
					<p class="mb-2 text-xs text-muted-foreground" data-fleet-preview-review>
						Wheelhouse’s own live review of {who.name}’s preview, relayed from their computer. What
						you send goes to {who.name}, not to your Firstmate.
					</p>
				{/if}
				{#if verdict}
					{#if kept?.verdicts.some((v) => v.reviewer.id === verdict.reviewer.id)}
						<div class="mb-2">
							<FleetVerdicts
								review={kept}
								only={verdict.reviewer.id}
								onpassed={() => void setNotifyState(n, 'handed_to_firstmate', token)}
							/>
						</div>
					{:else}
						<p class="mb-2 text-xs text-muted-foreground">
							The pack is kept on the computer that asked for this review.
						</p>
					{/if}
				{/if}
				{#if loopAsk}
					<p class="mb-2 text-xs text-muted-foreground" data-fleet-review-request>
						Accept it and your first mate makes a first pass on the PR’s diff, here. You edit its
						notes and send {who.name} your verdict.
					</p>
				{/if}
				<div class="flex flex-wrap items-center gap-2">
					{#if loopAsk}
						<button
							type="button"
							class="flex min-h-9 cursor-pointer items-center gap-1.5 rounded-md bg-foreground px-3 text-xs font-medium text-background hover:opacity-90 disabled:cursor-default disabled:opacity-60 max-md:min-h-11"
							disabled={busy}
							data-fleet-accept
							onclick={takeIt}><CircleCheck class="size-3.5" aria-hidden="true" />Accept</button
						>
						<button
							type="button"
							class="flex min-h-9 cursor-pointer items-center gap-1.5 rounded-md border px-3 text-xs font-medium hover:bg-muted disabled:cursor-default disabled:opacity-60 max-md:min-h-11"
							disabled={busy}
							data-fleet-decline
							onclick={passIt}>Decline</button
						>
					{:else if loopVerdict}
						<button
							type="button"
							class="flex min-h-9 cursor-pointer items-center gap-1.5 rounded-md bg-foreground px-3 text-xs font-medium text-background hover:opacity-90 disabled:cursor-default disabled:opacity-60 max-md:min-h-11"
							disabled={busy}
							data-fleet-apply
							onclick={applyIt}
							><Send class="size-3.5" aria-hidden="true" />Let my first mate apply this</button
						>
					{/if}
					{#each actions as a, i (`${a.kind}-${i}`)}
						{#if a.kind === 'hand_to_firstmate'}
							<button
								type="button"
								class="flex min-h-9 cursor-pointer items-center gap-1.5 rounded-md px-3 text-xs font-medium disabled:cursor-default disabled:opacity-60 max-md:min-h-11 {i ===
									0 &&
								!loopAsk &&
								!loopVerdict
									? 'bg-foreground text-background hover:opacity-90'
									: 'border hover:bg-muted'}"
								disabled={busy}
								data-fleet-hand
								onclick={hand}><Send class="size-3.5" aria-hidden="true" />{a.label}</button
							>
						{:else if a.kind === 'open' && a.href}
							<a
								href={a.href}
								target={a.href.startsWith('/') ? undefined : '_blank'}
								rel="noreferrer"
								class="flex min-h-9 items-center gap-1.5 rounded-md px-3 text-xs font-medium max-md:min-h-11 {i ===
									0 &&
								!loopAsk &&
								!loopVerdict
									? 'bg-foreground text-background hover:opacity-90'
									: 'border hover:bg-muted'}"
								data-fleet-open><ExternalLink class="size-3.5" aria-hidden="true" />{a.label}</a
							>
						{:else if a.kind === 'reply' && target.ok}
							{@render replyButton(a.label, i === 0 && !loopAsk && !loopVerdict)}
						{/if}
					{/each}
					{#if target.ok && !actions.some((a) => a.kind === 'reply')}
						{@render replyButton('Reply', !actions.length)}
					{:else if !actions.length}<span class="text-xs text-muted-foreground"
							>For your information</span
						>{/if}
				</div>
				{@render replyForm()}
			{:else}
				<p class="text-xs text-muted-foreground">
					{expired ? 'Expired: what it was about is done, or it is past its time.' : 'Dismissed.'}
				</p>
			{/if}
			{#if handed && target.ok}
				<div class="mt-2 flex flex-wrap items-center gap-2">
					{@render replyButton('Reply', false)}
				</div>
				{@render replyForm()}
			{/if}
			{#if !target.ok}
				<p class="mt-1.5 text-xs text-muted-foreground" data-fleet-no-reply>{target.why}</p>
			{/if}
			{#each replies as r (r.at)}
				<p
					class="mt-2 rounded-md bg-muted/60 px-2.5 py-1.5 text-xs leading-snug"
					data-fleet-replied
				>
					<span class="font-medium">You replied</span>
					<span class="text-muted-foreground">· {time(r.at)}</span><br />{r.text}
				</p>
			{/each}
			{#if error}<p class="mt-1.5 text-xs text-danger" role="alert">{error}</p>{/if}
		</div>
		{#if how || n.alsoFrom.length}
			<p class="mt-2 flex items-center gap-1 text-[0.7rem] text-muted-foreground">
				<Radio class="size-3" aria-hidden="true" />Sent {how}{#if n.alsoFrom.length}; also from {n.alsoFrom
						.map((s) => senderOf({ source: s }).name)
						.join(', ')}{/if}
			</p>
		{/if}
	</div>
</article>

{#snippet replyButton(label: string, primary: boolean)}
	<button
		type="button"
		class="flex min-h-9 cursor-pointer items-center gap-1.5 rounded-md px-3 text-xs font-medium max-md:min-h-11 {primary
			? 'bg-foreground text-background hover:opacity-90'
			: 'border hover:bg-muted'}"
		aria-expanded={replying}
		data-fleet-reply
		onclick={() => (replying ? (replying = false) : void openReply())}
		><Reply class="size-3.5" aria-hidden="true" />{label}</button
	>
{/snippet}

{#snippet replyForm()}
	{#if replying}
		<form
			class="mt-2 flex flex-col gap-2 sm:flex-row sm:items-end"
			onsubmit={(e) => {
				e.preventDefault();
				void sendReply();
			}}
		>
			<textarea
				class="min-h-16 w-full flex-1 rounded-md border bg-background px-2.5 py-1.5 text-sm"
				placeholder="Reply to {target.ok ? target.name : 'them'}…"
				aria-label="Your reply"
				maxlength="1000"
				bind:this={box}
				onkeydown={(e) => {
					if (e.key !== 'Escape') return;
					e.preventDefault();
					e.stopPropagation();
					replying = false;
				}}
				bind:value={replyText}></textarea>
			<button
				type="submit"
				class="flex min-h-9 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md bg-foreground px-3 text-xs font-medium text-background disabled:opacity-60 max-md:min-h-11"
				disabled={busy || !replyText.trim()}>Send reply</button
			>
		</form>
	{/if}
{/snippet}
