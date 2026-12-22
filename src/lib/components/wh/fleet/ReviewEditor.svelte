<script lang="ts">
	import { ExternalLink, LoaderCircle, Plus, Send, Trash2 } from '@lucide/svelte';
	import { untrack } from 'svelte';
	import { askFirstPassAgain, saveDraft, sendVerdict } from '$lib/client/reviewloop';
	import {
		LIMITS,
		RR_VERDICTS,
		VERDICT_WORDS,
		type FirstPassDraft,
		type MateAsk,
		type RequestGithub,
		type RequestNote,
		type RequestVerdict,
		type ReviewRequest
	} from '$lib/reviewrequests';

	/**
	 * A request the captain is reviewing (lib/reviewrequests.ts): their first mate's first pass,
	 * kept on this computer, as a draft they finish themselves (the verdict, the summary, each
	 * note at its place in the PR, notes of their own), then **Send** to whoever asked,
	 * optionally posted to GitHub as their PR review. Edits are kept here as they go.
	 */
	let {
		request,
		draft,
		ask,
		token,
		onsent
	}: {
		request: ReviewRequest;
		draft: FirstPassDraft | null;
		ask: MateAsk | null;
		token: string;
		onsent: (github: RequestGithub | null) => void;
	} = $props();

	interface Editing {
		body: string;
		path: string;
		line: string;
		mine: boolean;
	}
	const toEditing = (n: RequestNote): Editing => ({
		body: n.body,
		path: n.path ?? '',
		line: n.line ? String(n.line) : '',
		mine: n.mine === true
	});

	let started = $state(untrack(() => !!draft));
	let verdict = $state<RequestVerdict>(untrack(() => draft?.verdict ?? 'comments'));
	let summary = $state(untrack(() => draft?.summary ?? ''));
	let notes = $state<Editing[]>(untrack(() => (draft?.notes ?? []).map(toEditing)));
	let github = $state(false);
	let busy = $state<string | null>(null);
	let failure = $state('');
	let seenDraft = untrack(() => draft?.at ?? 0);

	// The first pass lands while the page is open: take it, unless the captain started writing.
	$effect(() => {
		const d = draft;
		if (!d || d.at === seenDraft) return;
		seenDraft = d.at;
		if (started && (summary.trim() || notes.length)) return;
		verdict = d.verdict ?? 'comments';
		summary = d.summary;
		notes = d.notes.map(toEditing);
		started = true;
	});

	const waiting = $derived(!draft && !started && !!ask && ask.answered === null);
	const toNotes = (): RequestNote[] =>
		notes
			.filter((n) => n.body.trim())
			.map((n) => {
				const at = Number(n.line);
				return {
					body: n.body.trim(),
					...(n.path.trim() ? { path: n.path.trim() } : {}),
					...(n.path.trim() && Number.isSafeInteger(at) && at > 0 ? { line: at } : {}),
					...(n.mine ? { mine: true } : {})
				};
			});

	let saveTimer: ReturnType<typeof setTimeout> | undefined;
	function keep() {
		clearTimeout(saveTimer);
		saveTimer = setTimeout(() => {
			void saveDraft(request.fleet.slug, request.id, { verdict, summary, notes: toNotes() }, token)
				.then((r) => (seenDraft = r.draft.at))
				.catch(() => {});
		}, 800);
	}
	$effect(() => () => clearTimeout(saveTimer));

	async function send() {
		if (busy) return;
		busy = 'send';
		failure = '';
		clearTimeout(saveTimer);
		try {
			const r = await sendVerdict(
				request.fleet.slug,
				request.id,
				{ verdict, summary, notes: toNotes(), github },
				token
			);
			onsent(r.github ?? null);
		} catch (e) {
			failure = (e as Error).message;
			// Not sent: what was written stays here.
			keep();
		} finally {
			busy = null;
		}
	}

	async function again() {
		busy = 'again';
		failure = '';
		try {
			const r = await askFirstPassAgain(request.fleet.slug, request.id, token);
			if (!r.noted) failure = r.noteError ?? 'Firstmate didn’t get the note.';
		} catch (e) {
			failure = (e as Error).message;
		} finally {
			busy = null;
		}
	}

	const add = () => {
		notes = [...notes, { body: '', path: '', line: '', mine: true }];
		started = true;
	};
	const drop = (i: number) => {
		notes = notes.filter((_, j) => j !== i);
		keep();
	};
</script>

<div class="space-y-3" data-testid="review-editor" data-request={request.id}>
	<p class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
		<a
			href={`${request.pr.url}/files`}
			target="_blank"
			rel="noreferrer"
			class="inline-flex items-center gap-1 text-sea hover:underline"
			>The diff on GitHub<ExternalLink class="size-3" aria-hidden="true" /></a
		>
		{#if request.note}<span class="text-muted-foreground"
				>{request.requester.name}’s note: “{request.note}”</span
			>{/if}
	</p>

	{#if waiting}
		<div class="rounded-md border border-dashed px-3 py-3 text-sm" data-testid="review-waiting">
			<p class="flex items-center gap-2 text-muted-foreground">
				<LoaderCircle class="size-4 animate-spin" aria-hidden="true" />Your first mate is making its
				first pass on the diff. Its notes appear here for you to edit.
			</p>
			<div class="mt-2 flex flex-wrap gap-3 text-xs">
				<button
					type="button"
					class="text-sea hover:underline disabled:opacity-60"
					disabled={busy !== null}
					onclick={() => (started = true)}
					data-testid="review-write-own">Write it yourself instead</button
				>
				<button
					type="button"
					class="text-muted-foreground hover:text-foreground hover:underline disabled:opacity-60"
					disabled={busy !== null}
					onclick={again}>Remind your first mate</button
				>
			</div>
		</div>
	{:else}
		{#if draft}
			<p class="text-xs text-muted-foreground" data-testid="review-draft-from">
				Your first mate’s first pass: {draft.notes.length}
				{draft.notes.length === 1 ? 'note' : 'notes'}. Edit, remove or add before you send; nothing
				leaves this computer until then.
			</p>
		{/if}
		<fieldset class="flex flex-wrap gap-2" data-testid="review-verdict">
			<legend class="sr-only">Your verdict</legend>
			{#each RR_VERDICTS as v (v)}
				<label
					class="flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-sm has-[:checked]:border-foreground has-[:checked]:bg-muted"
				>
					<input
						type="radio"
						name="verdict-{request.id}"
						value={v}
						bind:group={verdict}
						onchange={keep}
						class="accent-primary"
					/>{VERDICT_WORDS[v].label}
				</label>
			{/each}
		</fieldset>
		<div>
			<label class="mono-label" for="summary-{request.id}">Summary</label>
			<textarea
				id="summary-{request.id}"
				class="mt-1 block min-h-16 w-full rounded-md border bg-background px-2.5 py-1.5 text-sm"
				maxlength={LIMITS.summary}
				placeholder="What you found, in a line or two"
				bind:value={summary}
				oninput={keep}
				data-testid="review-summary"></textarea>
		</div>
		<div>
			<p class="mono-label">Notes</p>
			{#if notes.length}
				<ol class="mt-1 space-y-2" data-testid="review-notes">
					{#each notes as n, i (i)}
						<li class="rounded-md border px-2.5 py-2" data-note-mine={n.mine}>
							<div class="flex flex-wrap items-center gap-2 text-xs">
								<label class="sr-only" for="note-path-{request.id}-{i}">File</label>
								<input
									id="note-path-{request.id}-{i}"
									class="h-7 min-w-0 flex-1 rounded border bg-background px-2 font-mono text-[0.72rem]"
									placeholder="path/in/the/repo (blank: the whole PR)"
									maxlength={LIMITS.path}
									bind:value={n.path}
									oninput={keep}
								/>
								<label class="sr-only" for="note-line-{request.id}-{i}">Line</label>
								<input
									id="note-line-{request.id}-{i}"
									class="h-7 w-16 rounded border bg-background px-2 font-mono text-[0.72rem]"
									placeholder="line"
									inputmode="numeric"
									bind:value={n.line}
									oninput={keep}
								/>
								<span class="text-muted-foreground">{n.mine ? 'Yours' : 'First mate'}</span>
								<button
									type="button"
									class="ml-auto inline-flex items-center gap-1 text-muted-foreground hover:text-danger"
									onclick={() => drop(i)}
									aria-label="Remove this note"
									><Trash2 class="size-3.5" aria-hidden="true" /></button
								>
							</div>
							<label class="sr-only" for="note-body-{request.id}-{i}">Note</label>
							<textarea
								id="note-body-{request.id}-{i}"
								class="mt-1.5 block min-h-12 w-full rounded border bg-background px-2 py-1 text-sm"
								maxlength={LIMITS.noteBody}
								bind:value={n.body}
								oninput={keep}></textarea>
						</li>
					{/each}
				</ol>
			{:else}
				<p class="mt-1 text-xs text-muted-foreground">No notes yet.</p>
			{/if}
			<button
				type="button"
				class="mt-2 inline-flex items-center gap-1 text-xs text-sea hover:underline"
				onclick={add}
				data-testid="review-add-note"><Plus class="size-3.5" aria-hidden="true" />Add a note</button
			>
		</div>
		<label class="flex cursor-pointer items-start gap-2 text-sm">
			<input
				type="checkbox"
				class="mt-0.5 accent-primary"
				bind:checked={github}
				data-testid="review-github"
			/>
			<span
				>Also post it on GitHub as your review
				<span class="block text-xs text-muted-foreground"
					>Fleetyard posts it as you, with the GitHub sign-in you gave it. Notes with a file and
					line go on those lines.</span
				></span
			>
		</label>
		<div class="flex flex-wrap items-center gap-3">
			<button
				type="button"
				class="inline-flex h-9 items-center gap-1.5 rounded-md bg-foreground px-3 text-sm font-medium text-background hover:opacity-90 disabled:opacity-60"
				disabled={busy !== null || !summary.trim()}
				onclick={send}
				data-testid="review-send"
				>{#if busy === 'send'}<LoaderCircle
						class="size-3.5 animate-spin"
						aria-hidden="true"
					/>{:else}<Send class="size-3.5" aria-hidden="true" />{/if}Send to {request.requester
					.name}</button
			>
			<span class="text-xs text-muted-foreground"
				>{request.requester.name} gets your verdict, summary and notes; their first mate can apply them.</span
			>
		</div>
	{/if}
	{#if failure}<p class="text-sm text-danger" role="alert">{failure}</p>{/if}
</div>
