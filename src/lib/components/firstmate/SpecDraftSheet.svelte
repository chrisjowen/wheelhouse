<script lang="ts">
	/**
	 * A New task conversation's draft spec, beside the chat (lib/chat/specs.ts):
	 * what Firstmate wrote in its latest `spec-draft` block, part by part (the
	 * captain's intent, scope, done when, decisions and open questions, and any
	 * heading of its own), how far it has come, and the files attached in the
	 * conversation. It is read-only: the captain says what to change in the
	 * chat, and edits the brief itself at Create task.
	 */
	import { FileText, X } from '@lucide/svelte';
	import { isImage, thumbUrl, type Attachment } from '$lib/chat/attachments';
	import { markdown } from '$lib/chat/markdown';
	import type { DraftKey, Readiness, SpecConversation, SpecDraft } from '$lib/chat/specs';
	import SpecIcon from './SpecIcon.svelte';

	let {
		spec,
		draft,
		ready,
		files,
		taskTitle = null,
		onCreate,
		onOpenTask,
		onClose
	}: {
		spec: SpecConversation;
		draft: SpecDraft | null;
		ready: Readiness;
		files: Attachment[];
		/** The linked task's title, once Firstmate made it. */
		taskTitle?: string | null;
		onCreate: () => void;
		onOpenTask: (id: string) => void;
		/** As a sheet over the chat (a narrow screen): put it away. */
		onClose?: () => void;
	} = $props();

	const ORDER: { key: DraftKey; label: string; empty: string }[] = [
		{
			key: 'intent',
			label: 'Captain’s intent',
			empty: 'Tell Firstmate what you want, in your own words. It lands here.'
		},
		{ key: 'in', label: 'In scope', empty: 'Firstmate fills this in as you talk.' },
		{ key: 'out', label: 'Out of scope', empty: '' },
		{ key: 'done', label: 'Done when', empty: 'How you’ll know it worked.' },
		{
			key: 'decisions',
			label: 'Decisions',
			empty: 'Calls you make in the chat are recorded here.'
		},
		{ key: 'open', label: 'Open questions', empty: '' },
		{ key: 'notes', label: 'Notes', empty: '' }
	];
	const body = (key: DraftKey) =>
		draft?.sections
			.filter((s) => s.key === key && s.body)
			.map((s) => s.body)
			.join('\n\n') ?? '';
	const own = $derived(draft?.sections.filter((s) => s.key === null && s.body) ?? []);
	const at = $derived(
		spec.draftAt
			? new Date(spec.draftAt).toLocaleString([], {
					weekday: 'short',
					hour: '2-digit',
					minute: '2-digit'
				})
			: null
	);
</script>

<div class="flex h-full min-h-0 flex-col" data-spec-draft={spec.id}>
	<div class="flex items-center gap-2 border-b px-5 py-3">
		<span class="mono-label text-gold">Draft spec{spec.taskId ? '' : ' · no task yet'}</span>
		<span class="ml-auto flex gap-[3px]" role="img" aria-label="{ready.filled} of 5 parts filled">
			{#each [0, 1, 2, 3, 4] as i (i)}<span
					class="size-1.5 rounded-full {i < ready.filled ? 'bg-gold' : 'bg-border'}"
				></span>{/each}
		</span>
		<span class="text-xs text-muted-foreground tabular-nums">{ready.filled}/5</span>
		{#if onClose}
			<button
				type="button"
				class="-mr-2 flex size-11 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted"
				aria-label="Back to the chat"
				onclick={onClose}><X class="size-4" /></button
			>
		{/if}
	</div>
	<div class="no-scrollbar min-h-0 flex-1 overflow-y-auto px-5 py-4">
		<h3
			class="font-title text-[1.7rem] leading-tight {draft?.title
				? ''
				: 'text-muted-foreground italic'}"
			data-spec-draft-title
		>
			{draft?.title ?? 'Untitled'}
		</h3>
		{#each ORDER as s (s.key)}
			{@const md = body(s.key)}
			{#if md || s.empty}
				<section class="sheet-sec" data-spec-part={s.key}>
					<h4 class="mono-label {s.key === 'open' ? 'text-gold' : ''}">{s.label}</h4>
					{#if md}
						<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitised by markdown() -->
						<div class="chat-md sheet-body">{@html markdown(md)}</div>
					{:else}
						<p class="text-sm text-muted-foreground italic">{s.empty}</p>
					{/if}
				</section>
			{/if}
		{/each}
		{#each own as s, i (i)}
			<section class="sheet-sec">
				<h4 class="mono-label">{s.heading}</h4>
				<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitised by markdown() -->
				<div class="chat-md sheet-body">{@html markdown(s.body)}</div>
			</section>
		{/each}
		<section class="sheet-sec" data-spec-part="files">
			<h4 class="mono-label">Files</h4>
			{#if files.length}
				<ul class="flex flex-col gap-1.5">
					{#each files as f (f.path)}
						{@const thumb = isImage(f.type) ? thumbUrl(f) : null}
						<li class="flex items-center gap-2 text-sm">
							{#if thumb}<img
									src={thumb}
									alt=""
									class="size-8 shrink-0 rounded border object-cover"
								/>{:else}<FileText
									class="size-4 shrink-0 text-muted-foreground"
									aria-hidden="true"
								/>{/if}<span class="min-w-0 truncate">{f.name}</span>
						</li>
					{/each}
				</ul>
				<p class="mt-2 text-xs text-muted-foreground">
					Firstmate copies them into the task at Create, so removing the conversation keeps them.
				</p>
			{:else}
				<p class="text-sm text-muted-foreground italic">
					Screenshots and documents you attach in the chat.
				</p>
			{/if}
		</section>
		<p class="mt-4 text-xs text-muted-foreground">
			Firstmate keeps this draft up to date as you talk{at ? ` (last at ${at})` : ''}. Say what to
			change in the chat; the brief can be edited at Create.
		</p>
	</div>
	<div class="flex items-center gap-3 border-t px-5 py-3" data-spec-ready-bar>
		<SpecIcon kind="spec" class="size-4 shrink-0 {ready.ready ? 'text-teal' : 'text-gold'}" />
		{#if spec.taskId}
			<span class="min-w-0 flex-1 truncate text-sm"
				>Task created: <button
					type="button"
					class="cursor-pointer underline underline-offset-2"
					onclick={() => onOpenTask(spec.taskId!)}>{taskTitle ?? spec.taskId}</button
				></span
			>
		{:else}
			<span class="min-w-0 flex-1 text-sm text-muted-foreground"
				>{spec.askedAt
					? 'Sent to Firstmate. The task shows here once it exists.'
					: ready.ready
						? 'Ready to become a task.'
						: ready.open
							? `${ready.open} open ${ready.open === 1 ? 'question' : 'questions'}. You can still create it.`
							: `${ready.filled} of 5 parts filled. You can create the task at any point.`}</span
			>
			{#if spec.status === 'open'}
				<button
					type="button"
					class="min-h-9 shrink-0 cursor-pointer rounded-md px-3 text-sm font-medium max-md:min-h-11 {ready.ready
						? 'bg-gold text-background'
						: 'border hover:bg-muted'}"
					onclick={onCreate}>Create task from this</button
				>
			{/if}
		{/if}
	</div>
</div>

<style>
	.sheet-sec {
		margin-top: 1.1rem;
		border-top: 1px solid var(--hair);
		padding-top: 0.8rem;
	}
	.sheet-sec h4 {
		margin-bottom: 0.4rem;
	}
	.sheet-body {
		font-size: 0.95rem;
	}
</style>
