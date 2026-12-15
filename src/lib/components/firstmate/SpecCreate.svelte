<script lang="ts">
	/**
	 * Create task from a New task conversation (lib/chat/specs.ts): the captain
	 * checks what Firstmate will brief the crew with, the title, the project
	 * (required here), how it starts, the brief (the draft's intent, scope and
	 * done when, editable) and what goes with it, and what happens to the
	 * conversation after (removed by default, with Undo). Nothing is created
	 * here: Create sends one message in the conversation and Firstmate makes
	 * the task as it always does, then links it back (`onSend`).
	 */
	import { FileText } from '@lucide/svelte';
	import {
		briefOf,
		items,
		START_WORDS,
		type SpecConversation,
		type SpecDraft,
		type SpecStart
	} from '$lib/chat/specs';
	import type { Attachment } from '$lib/chat/attachments';

	let {
		open = $bindable(false),
		spec,
		title,
		draft,
		files,
		projects,
		canSend,
		onSend
	}: {
		open?: boolean;
		spec: SpecConversation;
		title: string;
		draft: SpecDraft | null;
		files: Attachment[];
		projects: { id: string; label: string }[];
		/** Why Firstmate cannot be told now, or null when it can. */
		canSend: string | null;
		onSend: (ask: {
			title: string;
			project: string;
			start: SpecStart;
			brief: string;
			decisions: string[];
			files: Attachment[];
			after: 'remove' | 'keep';
		}) => Promise<boolean>;
	} = $props();

	let dialog = $state<HTMLDialogElement | null>(null);
	let name = $state('');
	let project = $state('');
	let start = $state<SpecStart>('prototype');
	let brief = $state('');
	let after = $state<'remove' | 'keep'>('remove');
	let busy = $state(false);
	let error = $state<string | null>(null);
	const decisions = $derived(items(draft, 'decisions'));
	const open_ = $derived(items(draft, 'open'));

	$effect(() => {
		if (!dialog) return;
		if (open && !dialog.open) {
			name = title === 'New task' ? '' : title;
			project = spec.project ?? '';
			brief = briefOf(draft);
			error = null;
			dialog.showModal();
		} else if (!open && dialog.open) dialog.close();
	});

	async function submit(e: SubmitEvent) {
		e.preventDefault();
		if (busy || !project || !name.trim() || !brief.trim()) return;
		busy = true;
		error = null;
		const ok = await onSend({
			title: name.trim(),
			project,
			start,
			brief,
			decisions,
			files,
			after
		});
		busy = false;
		if (ok) open = false;
		else error = 'Firstmate could not be told. Try again in a moment.';
	}
	const field = 'w-full rounded-md border bg-background px-2.5 py-2 text-sm max-md:min-h-11';
</script>

<dialog
	bind:this={dialog}
	class="m-auto w-[min(94vw,40rem)] max-w-none rounded-xl border bg-background p-0 text-foreground shadow-xl backdrop:bg-black/50 max-sm:m-0 max-sm:h-full max-sm:max-h-none max-sm:w-full max-sm:rounded-none"
	aria-labelledby="spec-create-title"
	onclose={() => (open = false)}
	onclick={(e) => e.target === dialog && !busy && (open = false)}
	data-spec-create-sheet
>
	{#if open}
		<form class="grid gap-4 px-5 pt-4 pb-5" onsubmit={submit}>
			<div>
				<h2 id="spec-create-title" class="font-title text-2xl">
					Create a <em class="text-gold">task</em> from this
				</h2>
				<p class="text-sm text-muted-foreground">
					Check what Firstmate will brief the crew with. Edit anything; nothing starts until you
					press Create.
				</p>
			</div>
			<label class="grid gap-1.5">
				<span class="mono-label">Title</span>
				<input class={field} bind:value={name} maxlength="120" required data-spec-create-name />
			</label>
			<label class="grid gap-1.5">
				<span class="mono-label">Project</span>
				<select class={field} bind:value={project} required data-spec-create-project>
					<option value="" disabled>Pick the project</option>
					{#each projects as p (p.id)}<option value={p.id}>{p.label}</option>{/each}
				</select>
			</label>
			<fieldset class="grid gap-1.5">
				<legend class="mono-label mb-1.5">How to start</legend>
				{#each Object.entries(START_WORDS) as [k, w] (k)}
					<label class="flex cursor-pointer items-start gap-2 text-sm">
						<input type="radio" name="spec-start" value={k} bind:group={start} class="mt-1" />
						<span
							><b>{w.label}</b><span class="text-muted-foreground">{` · ${w.detail}`}</span
							>{#if k === 'prototype'}<span class="mono-label ml-1.5 text-gold">Recommended</span
								>{/if}</span
						>
					</label>
				{/each}
			</fieldset>
			<label class="grid gap-1.5">
				<span class="mono-label">Captain’s intent · the brief</span>
				<textarea
					class="{field} min-h-40 font-[inherit] leading-relaxed"
					bind:value={brief}
					required
					placeholder="What you want built, in your own words."
					data-spec-create-brief></textarea>
			</label>
			<div class="grid gap-1 text-sm">
				<span class="mono-label">Goes with it</span>
				<span>The spec as the task’s Captain’s intent</span>
				{#if decisions.length}<span
						>{decisions.length}
						{decisions.length === 1 ? 'decision' : 'decisions'}: {decisions.join('; ')}</span
					>{/if}
				{#each files as f (f.path)}<span class="flex items-center gap-1.5"
						><FileText class="size-3.5 text-muted-foreground" aria-hidden="true" />{f.name}
						<span class="text-xs text-muted-foreground">copied into the task</span></span
					>{/each}
				{#if open_.length}<span class="text-gold"
						>{open_.length} open {open_.length === 1 ? 'question' : 'questions'} left for the crew to
						settle</span
					>{/if}
			</div>
			<fieldset class="grid gap-1.5">
				<legend class="mono-label mb-1.5">Then this conversation</legend>
				<label class="flex cursor-pointer items-start gap-2 text-sm">
					<input type="radio" name="spec-after" value="remove" bind:group={after} class="mt-1" />
					<span
						><b>Remove it</b><span class="text-muted-foreground"
							>&nbsp;· what matters is on the task; Undo for a while</span
						></span
					>
				</label>
				<label class="flex cursor-pointer items-start gap-2 text-sm">
					<input type="radio" name="spec-after" value="keep" bind:group={after} class="mt-1" />
					<span
						><b>Keep it open</b><span class="text-muted-foreground">&nbsp;· linked to the task</span
						></span
					>
				</label>
			</fieldset>
			{#if canSend}<p class="text-sm text-danger" role="alert">{canSend}</p>{/if}
			{#if error}<p class="text-sm text-danger" role="alert">{error}</p>{/if}
			<div class="flex flex-wrap justify-end gap-2">
				<button
					type="button"
					class="min-h-9 cursor-pointer rounded-md border px-3 text-sm hover:bg-muted max-md:min-h-11"
					onclick={() => (open = false)}>Cancel</button
				>
				<button
					type="submit"
					class="min-h-9 cursor-pointer rounded-md bg-gold px-4 text-sm font-medium text-background disabled:opacity-60 max-md:min-h-11"
					disabled={busy || !!canSend || !project || !name.trim() || !brief.trim()}
					data-spec-create-send>Create task</button
				>
			</div>
		</form>
	{/if}
</dialog>
