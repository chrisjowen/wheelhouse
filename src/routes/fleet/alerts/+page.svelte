<script lang="ts">
	import { BellPlus, Megaphone, Route, Send, Trash2 } from '@lucide/svelte';
	import { invalidateAll } from '$app/navigation';
	import { sendToInbox } from '$lib/client/chat.svelte';
	import { deleteRule, keepRule, setKindDefault } from '$lib/client/notifications.svelte';
	import {
		alertAsk,
		eventName,
		KIND_WORDS,
		parseRecipients,
		RULE_EVENTS,
		ruleWords,
		SEND_WORDS,
		SENDABLE_KINDS,
		toWords,
		type KindDefault,
		type NotifyKind,
		type NotifyRule,
		type NotifyTo,
		type RuleEvent,
		type SendMode,
		type SentRecord
	} from '$lib/notifications';
	import { edit, entryFor, model, setStageField } from '$lib/passage-edit';
	import type { PassageEditorFile } from '$lib/types';

	/**
	 * Fleet → Alerts (docs/notifications.md, "Rules"): what this ship's events tell the
	 * fleet, and when. Four ways in: an alert said to Firstmate in plain words (its card's
	 * Keep this alert lands here), one set up by hand, what each kind of event does when no
	 * alert covers it, and a passage step that tells the fleet when a task reaches it. Sent
	 * lately shows what went, and how. Every alert can be switched off, changed or deleted.
	 */
	let { data } = $props();

	type View = {
		rules: NotifyRule[];
		defaults: Record<RuleEvent, KindDefault>;
		sent: SentRecord[];
		/** Why nothing goes out now (a gateway without notifications, Fleet chat off). */
		held?: string | null;
	};
	const view = $derived(data.alerts as View | null);
	const token = $derived(data.sessionToken as string);
	const offered = RULE_EVENTS.filter((e) => e.offered);
	const toText = (t: NotifyTo) =>
		'fleet' in t
			? 'fleet'
			: 'team' in t
				? `team:${t.team}`
				: 'people' in t
					? (t.people as string[]).join(', ')
					: 'fleet';

	let error = $state<string | null>(null);
	let notice = $state<string | null>(null);
	async function run(p: Promise<{ ok: boolean; error?: string }>, done?: string) {
		error = null;
		notice = null;
		const r = await p;
		if (!r.ok) error = (r as { error: string }).error;
		else {
			if (done) notice = done;
			await invalidateAll();
		}
	}

	// ---- plain words, through Firstmate ----
	let words = $state('');
	let asking = $state(false);
	const EXAMPLES = [
		'Whenever I open a PR on tidepool, ask the fleet for a review',
		'When a preview is ready, ask me first, then tell the platform team',
		'When a task is blocked, tell Maya'
	];
	async function askFirstmate() {
		if (!words.trim() || asking) return;
		asking = true;
		const r = await sendToInbox(alertAsk(words), token);
		asking = false;
		if (r.ok) {
			notice = 'Sent to Firstmate: it answers in the chat with an alert for you to keep.';
			words = '';
		} else error = r.error;
	}

	// ---- by hand ----
	let draft = $state({
		on: 'ship.pr.raised' as RuleEvent,
		projects: '',
		match: '',
		to: 'fleet',
		as: 'review' as NotifyKind,
		send: 'auto' as SendMode
	});
	const draftTo = $derived(parseRecipients(draft.to));
	function addRule(e: SubmitEvent) {
		e.preventDefault();
		if (!draftTo) return;
		void run(
			keepRule(
				{
					on: draft.on,
					projects: draft.projects.trim() ? draft.projects.split(/[\s,]+/).filter(Boolean) : null,
					match: draft.on === 'ship.task.step' ? draft.match.trim() || null : null,
					to: draftTo,
					as: draft.as,
					send: draft.send,
					made: { via: 'settings' }
				},
				token
			),
			'Alert kept.'
		);
	}
	const change = (r: NotifyRule, patch: Partial<NotifyRule>) =>
		void run(keepRule({ ...r, ...patch }, token));

	// ---- a passage step ----
	let project = $state('');
	let passage = $state<PassageEditorFile | null>(null);
	let passageError = $state<string | null>(null);
	let stepTo = $state('fleet');
	let stepAs = $state<NotifyKind>('fyi');
	async function readPassage(id: string) {
		passage = null;
		passageError = null;
		if (!id) return;
		const r = await fetch(`/api/projects/${encodeURIComponent(id)}/passage/file?target=captain`);
		const v = (await r.json().catch(() => null)) as
			(PassageEditorFile & { message?: string }) | null;
		if (r.ok && v) passage = v;
		else passageError = v?.message ?? `Its passage could not be read (${r.status}).`;
	}
	const steps = $derived(passage ? passage.below.ship.steps : []);
	const notified = $derived.by(() => {
		const m = passage ? model(passage.file.text) : null;
		// Rebuilt on each change, never mutated afterwards: a plain Map.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		const out = new Map<string, { to: string; as: string }>();
		for (const s of m?.stages ?? []) {
			const n = s.notify as { to?: unknown; as?: unknown } | undefined;
			if (typeof s.id === 'string' && n && typeof n.to === 'string')
				out.set(s.id, { to: n.to, as: typeof n.as === 'string' ? n.as : 'fyi' });
		}
		return out;
	});
	async function setStep(id: string, on: boolean) {
		if (!passage || !project) return;
		const to = parseRecipients(stepTo);
		if (on && !to) {
			passageError = 'Say who hears it: fleet, logins, or team:<name>.';
			return;
		}
		const text = edit(passage.file.text, (doc) => {
			const i = entryFor(doc, id);
			setStageField(doc, i, 'notify', on ? { to: stepTo.trim(), as: stepAs } : null);
		});
		const r = await fetch(`/api/projects/${encodeURIComponent(project)}/passage/file`, {
			method: 'PUT',
			headers: { 'content-type': 'application/json', 'x-wheelhouse-session': token },
			body: JSON.stringify({ target: 'captain', text, baseDigest: passage.file.digest })
		});
		const v = (await r.json().catch(() => null)) as
			(PassageEditorFile & { message?: string; errors?: string[] }) | null;
		if (r.ok && v) {
			passage = v;
			notice = on
				? `Every ${project} task now tells ${toWords(to!)} when it reaches that step.`
				: 'That step no longer tells the fleet.';
		} else passageError = v?.errors?.[0] ?? v?.message ?? `Not saved (${r.status}).`;
	}

	const when = (at: number) =>
		new Date(at).toLocaleString([], {
			day: 'numeric',
			month: 'short',
			hour: '2-digit',
			minute: '2-digit'
		});
	const VIA: Record<string, string> = {
		rule: 'an alert',
		default: 'your Fleet alerts default',
		passage: 'a passage step',
		manual: 'Tell the fleet',
		slash: '/notify'
	};
	const field = 'rounded-md border bg-background px-2 py-1.5 text-sm max-md:min-h-11';
</script>

<svelte:head><title>Alerts · Fleet · Wheelhouse</title></svelte:head>

<p class="mono-label">Fleet · Alerts</p>
<h1 class="mt-2 font-title text-3xl">Fleet alerts</h1>
<p class="mt-2 max-w-prose text-sm text-muted-foreground">
	What your ship tells the fleet, and when. An event is something that happened on your ship (a PR
	raised, a task blocked); an alert turns it into a notification for the people it names, who see it
	as a card in their Fleet thread and can hand it to their Firstmate. Nothing is sent until you have
	seen it once: until you choose, a PR, a blocked task and a preview ask you first.
</p>

{#if error}<p class="mt-4 text-sm text-danger" role="alert">{error}</p>{/if}
{#if notice}<p class="mt-4 text-sm text-teal" role="status" data-alerts-notice>{notice}</p>{/if}

{#if !view}
	<p class="mt-6 max-w-prose rounded-md border bg-muted/40 px-3.5 py-3 text-sm">
		Fleet’s notifications are not on for this computer. Turn Fleet on, and connect this computer to
		Fleetyard in <a class="font-medium underline" href="/fleet">Fleet</a>.
	</p>
{:else}
	<section class="mt-8" aria-labelledby="alerts-words">
		<h2 id="alerts-words" class="flex items-center gap-2 font-title text-xl">
			<BellPlus class="size-5 text-brass" aria-hidden="true" />New alert, in your words
		</h2>
		<p class="mt-1 text-sm text-muted-foreground">
			Firstmate turns it into an alert and answers in the chat with a card to keep.
		</p>
		<form
			class="mt-3 flex max-w-3xl flex-col gap-2 sm:flex-row"
			onsubmit={(e) => {
				e.preventDefault();
				void askFirstmate();
			}}
		>
			<input
				class="{field} min-w-0 flex-1"
				bind:value={words}
				placeholder="Whenever I open a PR on tidepool, ask the fleet for a review"
				aria-label="The alert, in your words"
			/>
			<button
				type="submit"
				class="flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-md bg-foreground px-3 text-sm font-medium text-background disabled:opacity-60 max-md:min-h-11"
				disabled={asking || !words.trim()}
				><Send class="size-4" aria-hidden="true" />Ask Firstmate</button
			>
		</form>
		<div class="mt-2 flex flex-wrap gap-1.5">
			{#each EXAMPLES as ex (ex)}
				<button
					type="button"
					class="min-h-8 cursor-pointer rounded-full border px-2.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground max-md:min-h-11"
					onclick={() => (words = ex)}>{ex}</button
				>
			{/each}
		</div>
	</section>

	<section class="mt-10" aria-labelledby="alerts-yours">
		<h2 id="alerts-yours" class="font-title text-xl">Your alerts</h2>
		{#if !view.rules.length}
			<p class="mt-2 text-sm text-muted-foreground">
				None yet. Say one to Firstmate above, set one up by hand below, or add a passage step.
			</p>
		{/if}
		<ul class="mt-3 grid max-w-3xl gap-3">
			{#each view.rules as r (r.id)}
				<li
					class="rounded-lg border border-l-[3px] bg-card px-4 py-3 {r.enabled
						? 'border-l-brass'
						: 'border-l-border opacity-75'}"
					data-alert-rule={r.id}
				>
					<div class="flex flex-wrap items-start gap-x-3 gap-y-1">
						<div class="min-w-0 flex-1">
							<p class="font-medium">{r.name}</p>
							<p class="text-sm text-muted-foreground">{ruleWords(r)}</p>
							{#if r.made.words}<p class="mt-0.5 text-xs text-muted-foreground italic">
									“{r.made.words}”
								</p>{/if}
						</div>
						<label class="flex min-h-9 items-center gap-2 text-sm max-md:min-h-11">
							<input
								type="checkbox"
								checked={r.enabled}
								onchange={(e) => change(r, { enabled: e.currentTarget.checked })}
							/>On
						</label>
					</div>
					<div class="mt-2 flex flex-wrap items-center gap-2 text-sm">
						<select
							class={field}
							value={r.send}
							aria-label="How it sends"
							onchange={(e) => change(r, { send: e.currentTarget.value as SendMode })}
						>
							{#each ['auto', 'ask', 'off'] as const as m (m)}<option value={m}
									>{SEND_WORDS[m]}</option
								>{/each}
						</select>
						<select
							class={field}
							value={r.as}
							aria-label="As what"
							onchange={(e) => change(r, { as: e.currentTarget.value as NotifyKind })}
						>
							{#each SENDABLE_KINDS as k (k)}<option value={k}>{KIND_WORDS[k].name}</option>{/each}
						</select>
						<span class="text-xs text-muted-foreground"
							>Made {r.made.via === 'chat'
								? 'with Firstmate'
								: r.made.via === 'passage'
									? 'by a passage step'
									: 'by hand'}
							· fired {r.fired}×{#if r.lastFiredAt}, last {when(r.lastFiredAt)}{/if}</span
						>
						<button
							type="button"
							class="ml-auto flex min-h-9 cursor-pointer items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-muted hover:text-danger max-md:min-h-11"
							onclick={() => void run(deleteRule(r.id, token), 'Alert deleted.')}
							><Trash2 class="size-3.5" aria-hidden="true" />Delete</button
						>
					</div>
				</li>
			{/each}
		</ul>

		<form
			class="mt-4 grid max-w-3xl gap-3 rounded-lg border border-dashed px-4 py-3 sm:grid-cols-2"
			onsubmit={addRule}
			data-alert-new
		>
			<p class="text-sm font-medium sm:col-span-2">Set one up by hand</p>
			<label class="grid gap-1"
				><span class="mono-label">When</span>
				<select class={field} bind:value={draft.on}>
					{#each offered as e (e.kind)}<option value={e.kind}>{e.name}</option>{/each}
				</select></label
			>
			<label class="grid gap-1"
				><span class="mono-label">On projects</span>
				<input class={field} bind:value={draft.projects} placeholder="Any project" /></label
			>
			{#if draft.on === 'ship.task.step'}
				<label class="grid gap-1"
					><span class="mono-label">Step</span>
					<input class={field} bind:value={draft.match} placeholder="Landed" /></label
				>
			{/if}
			<label class="grid gap-1"
				><span class="mono-label">Tell</span>
				<input
					class={field}
					bind:value={draft.to}
					placeholder="fleet, maya, team:platform"
				/></label
			>
			<label class="grid gap-1"
				><span class="mono-label">As</span>
				<select class={field} bind:value={draft.as}>
					{#each SENDABLE_KINDS as k (k)}<option value={k}>{KIND_WORDS[k].name}</option>{/each}
				</select></label
			>
			<label class="grid gap-1"
				><span class="mono-label">Send</span>
				<select class={field} bind:value={draft.send}>
					<option value="auto">{SEND_WORDS.auto}</option>
					<option value="ask">{SEND_WORDS.ask}</option>
				</select></label
			>
			<div class="flex items-end sm:col-span-2">
				<button
					type="submit"
					class="min-h-9 cursor-pointer rounded-md border px-3 text-sm font-medium hover:bg-muted disabled:opacity-60 max-md:min-h-11"
					disabled={!draftTo}>Keep this alert</button
				>
			</div>
		</form>
	</section>

	<section class="mt-10" aria-labelledby="alerts-defaults">
		<h2 id="alerts-defaults" class="font-title text-xl">When no alert covers it</h2>
		<p class="mt-1 text-sm text-muted-foreground">What each kind of event does by itself.</p>
		<div class="mt-3 max-w-3xl overflow-x-auto">
			<table class="w-full min-w-[34rem] text-sm">
				<thead>
					<tr class="text-left">
						<th class="mono-label py-1.5 font-normal">Event</th>
						<th class="mono-label py-1.5 font-normal">Does</th>
						<th class="mono-label py-1.5 font-normal">To</th>
						<th class="mono-label py-1.5 font-normal">As</th>
					</tr>
				</thead>
				<tbody>
					{#each offered as e (e.kind)}
						{@const d = view.defaults[e.kind]}
						<tr class="border-t" data-alert-default={e.kind}>
							<td class="py-1.5 pr-2">{e.name}</td>
							<td class="py-1.5 pr-2">
								<select
									class={field}
									value={d.send}
									aria-label="What {e.name.toLowerCase()} does"
									onchange={(ev) =>
										void run(setKindDefault(e.kind, { ...d, send: ev.currentTarget.value }, token))}
								>
									{#each ['ask', 'auto', 'off'] as const as m (m)}<option value={m}
											>{SEND_WORDS[m]}</option
										>{/each}
								</select>
							</td>
							<td class="py-1.5 pr-2">
								<input
									class="{field} w-36"
									value={toText(d.to)}
									aria-label="Who hears {e.name.toLowerCase()}"
									onchange={(ev) => {
										const to = parseRecipients(ev.currentTarget.value);
										if (to) void run(setKindDefault(e.kind, { ...d, to }, token));
									}}
								/>
							</td>
							<td class="py-1.5">
								<select
									class={field}
									value={d.as}
									aria-label="As what"
									onchange={(ev) =>
										void run(setKindDefault(e.kind, { ...d, as: ev.currentTarget.value }, token))}
								>
									{#each SENDABLE_KINDS as k (k)}<option value={k}>{KIND_WORDS[k].name}</option
										>{/each}
								</select>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</section>

	<section class="mt-10" aria-labelledby="alerts-passage">
		<h2 id="alerts-passage" class="flex items-center gap-2 font-title text-xl">
			<Route class="size-5 text-brass" aria-hidden="true" />In a passage
		</h2>
		<p class="mt-1 max-w-prose text-sm text-muted-foreground">
			Notify the fleet as a step of a project’s passage: every task on that project tells them when
			it gets there, at once. It is kept in your own passage file for the project.
		</p>
		<div class="mt-3 flex max-w-3xl flex-wrap items-end gap-2">
			<label class="grid gap-1"
				><span class="mono-label">Project</span>
				<select
					class={field}
					bind:value={project}
					onchange={() => void readPassage(project)}
					data-alerts-project
				>
					<option value="">Choose a project…</option>
					{#each data.projects as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
				</select></label
			>
			<label class="grid gap-1"
				><span class="mono-label">Tell</span>
				<input class="{field} w-40" bind:value={stepTo} placeholder="fleet" /></label
			>
			<label class="grid gap-1"
				><span class="mono-label">As</span>
				<select class={field} bind:value={stepAs}>
					{#each SENDABLE_KINDS as k (k)}<option value={k}>{KIND_WORDS[k].name}</option>{/each}
				</select></label
			>
		</div>
		{#if passageError}<p class="mt-2 text-sm text-danger" role="alert">{passageError}</p>{/if}
		{#if passage}
			<ol class="mt-3 flex max-w-3xl flex-wrap items-center gap-1.5" data-alerts-steps>
				{#each steps as s, i (s.id)}
					{@const n = notified.get(s.id)}
					{#if i}<li aria-hidden="true" class="h-px w-3 bg-border"></li>{/if}
					<li>
						<button
							type="button"
							class="flex min-h-9 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-xs max-md:min-h-11 {n
								? 'border-brass bg-brass/10 font-medium text-foreground'
								: 'text-muted-foreground hover:bg-muted'}"
							title={n
								? `Tells ${toWords(parseRecipients(n.to) ?? { fleet: true })} when a task reaches ${s.label}. Click to stop.`
								: `Notify the fleet when a task reaches ${s.label}`}
							data-alerts-step={s.id}
							onclick={() => void setStep(s.id, !n)}
							>{#if n}<Megaphone
									class="size-3.5 text-brass"
									aria-hidden="true"
								/>{/if}{s.label}</button
						>
					</li>
				{/each}
			</ol>
			<p class="mt-2 text-xs text-muted-foreground">
				Click a step to add Notify the fleet to it; click it again to take it off.
			</p>
		{/if}
	</section>

	<section class="mt-10" aria-labelledby="alerts-sent">
		<h2 id="alerts-sent" class="font-title text-xl">Sent lately</h2>
		{#if view.held}
			<p class="mt-2 text-sm text-muted-foreground" data-alerts-held>
				Nothing is being sent: {view.held}
			</p>
		{/if}
		{#if !view.sent.length}
			<p class="mt-2 text-sm text-muted-foreground">Nothing sent from this computer yet.</p>
		{:else}
			<ul class="mt-3 grid max-w-3xl gap-1.5 text-sm">
				{#each view.sent.slice(0, 20) as s, i (`${s.at}-${i}`)}
					<li class="flex flex-wrap items-baseline gap-x-2 border-b pb-1.5" data-alerts-sent>
						<span class="text-xs text-muted-foreground tabular-nums">{when(s.at)}</span>
						<span class="font-medium">{s.title}</span>
						<span class="text-xs text-muted-foreground"
							>{KIND_WORDS[s.kind]?.name ?? s.kind} to {toWords(s.to)} in {s.fleetName ?? s.fleet} · by
							{VIA[s.via] ?? s.via}{#if s.rule}
								“{s.rule}”{/if}{#if s.recipients !== null}
								· reached {s.recipients}{/if}</span
						>
						{#if s.error}<span class="text-xs text-danger">Not sent: {s.error}</span>{/if}
					</li>
				{/each}
			</ul>
		{/if}
		<p class="mt-3 text-xs text-muted-foreground">
			{eventName('ship.task.waiting')} is sent once Fleetyard takes blocked tasks from ships; until then,
			tell them by hand with /notify or Tell the fleet.
		</p>
	</section>
{/if}
