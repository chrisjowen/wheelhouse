<script lang="ts">
	/**
	 * Over a New task conversation (lib/chat/specs.ts): its title (click to
	 * rename), that it has no task yet, its project (optional until Create),
	 * Create task from this, and Remove. Once Firstmate has made the task, Open
	 * task in place of Create. On a narrow screen Draft spec shows the draft
	 * over the chat.
	 */
	import { ChevronDown, Ellipsis, Sailboat, Trash2 } from '@lucide/svelte';
	import type { Readiness, SpecConversation } from '$lib/chat/specs';
	import SpecIcon from './SpecIcon.svelte';

	let {
		spec,
		title,
		ready,
		projects,
		wide,
		onRename,
		onProject,
		onCreate,
		onRemove,
		onRestore,
		onOpenTask,
		onDraft
	}: {
		spec: SpecConversation;
		title: string;
		ready: Readiness;
		/** The projects it can be for. */
		projects: { id: string; label: string }[];
		wide: boolean;
		onRename: (title: string) => void;
		onProject: (project: string | null) => void;
		onCreate: () => void;
		onRemove: () => void;
		/** Brings a removed conversation back. */
		onRestore: () => void;
		onOpenTask: (id: string) => void;
		/** Narrow: shows the draft spec over the chat. */
		onDraft: () => void;
	} = $props();

	let renaming = $state(false);
	let typed = $state('');
	let menu = $state(false);
	function startRename() {
		typed = spec.title || title;
		renaming = true;
	}
	function rename(e?: Event) {
		e?.preventDefault();
		renaming = false;
		if (typed.trim() !== title) onRename(typed.trim());
	}
	const tag = $derived(
		spec.status === 'removed'
			? 'Removed'
			: spec.taskId
				? 'Task created'
				: spec.askedAt
					? 'Creating the task'
					: 'New task · no task yet'
	);
</script>

<div class="border-b bg-panel/60 px-4 py-3 sm:px-6 lg:px-10" data-spec-header={spec.id}>
	<div class="flex flex-wrap items-center gap-x-3 gap-y-2">
		<SpecIcon kind="spec" class="size-5 shrink-0 text-gold" />
		<div class="min-w-0 flex-1 basis-48">
			{#if renaming}
				<form onsubmit={rename}>
					<!-- svelte-ignore a11y_autofocus -->
					<input
						class="w-full rounded-md border bg-background px-2 py-1 font-title text-xl italic"
						bind:value={typed}
						maxlength="120"
						aria-label="The conversation's title"
						autofocus
						onblur={() => rename()}
						onkeydown={(e) => e.key === 'Escape' && (renaming = false)}
					/>
				</form>
			{:else}
				<button
					type="button"
					class="max-w-full cursor-text truncate text-left font-title text-[1.45rem] leading-tight italic hover:text-gold"
					title="Rename"
					onclick={startRename}
					data-spec-title>{title}</button
				>
			{/if}
			<div class="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
				<span class="mono-label whitespace-nowrap text-gold" data-spec-state>{tag}</span>
				<label class="relative inline-flex items-center">
					<span class="sr-only">Project</span>
					<select
						class="cursor-pointer appearance-none rounded border bg-background py-0.5 pr-6 pl-2 font-mono text-[0.7rem] {spec.project
							? ''
							: 'border-dashed'}"
						value={spec.project ?? ''}
						onchange={(e) => onProject((e.currentTarget as HTMLSelectElement).value || null)}
						disabled={!!spec.taskId || spec.status === 'removed'}
						data-spec-project
					>
						<option value="">No project yet · optional</option>
						{#each projects as p (p.id)}<option value={p.id}>{p.label}</option>{/each}
					</select>
					<ChevronDown class="pointer-events-none absolute right-1.5 size-3" aria-hidden="true" />
				</label>
				{#if !spec.taskId && !spec.askedAt}
					<span class="whitespace-nowrap" data-spec-readiness
						>{ready.ready
							? 'Ready to create'
							: `Draft ${ready.filled}/5${ready.open ? ` · ${ready.open} open` : ''}`}</span
					>
				{/if}
			</div>
		</div>
		<div class="flex shrink-0 items-center gap-2 max-md:w-full max-md:justify-end">
			{#if !wide}
				<button
					type="button"
					class="min-h-11 shrink-0 cursor-pointer rounded-md border px-3 text-sm hover:bg-muted"
					onclick={onDraft}
					data-spec-show-draft>Draft spec</button
				>
			{/if}
			{#if spec.status === 'removed'}
				<button
					type="button"
					class="min-h-9 shrink-0 cursor-pointer rounded-md border px-3 text-sm hover:bg-muted max-md:min-h-11"
					onclick={onRestore}
					data-spec-restore>Bring it back</button
				>
			{/if}
			{#if spec.taskId}
				<button
					type="button"
					class="flex min-h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-3 text-sm hover:bg-muted max-md:min-h-11"
					onclick={() => onOpenTask(spec.taskId!)}
					data-spec-open-task><Sailboat class="size-4" aria-hidden="true" />Open task</button
				>
			{:else if spec.status === 'open'}
				<button
					type="button"
					class="min-h-9 shrink-0 cursor-pointer rounded-md px-3 text-sm font-medium max-md:min-h-11 {ready.ready
						? 'bg-gold text-background'
						: 'border border-gold/60 text-foreground hover:bg-gold/10'}"
					onclick={onCreate}
					data-spec-create
					>{spec.askedAt ? 'Create again…' : wide ? 'Create task from this' : 'Create task'}</button
				>
			{/if}
			{#if spec.status === 'open'}
				<div class="relative shrink-0">
					<button
						type="button"
						class="flex size-9 cursor-pointer items-center justify-center rounded-lg border text-muted-foreground hover:bg-muted max-md:size-11"
						aria-label="More"
						aria-expanded={menu}
						onclick={() => (menu = !menu)}
						data-spec-more><Ellipsis class="size-4" /></button
					>
					{#if menu}
						<div
							class="absolute top-full right-0 z-30 mt-1 w-64 rounded-lg border bg-background p-1 shadow-lg"
							role="menu"
						>
							<button
								type="button"
								role="menuitem"
								class="flex w-full cursor-pointer items-start gap-2 rounded-md px-2.5 py-2 text-left text-sm hover:bg-muted"
								onclick={() => {
									menu = false;
									onRemove();
								}}
								data-spec-remove
								><Trash2 class="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" /><span
									><span class="block font-medium">Remove conversation</span><span
										class="block text-xs text-muted-foreground"
										>{spec.taskId
											? 'The task keeps its brief, decisions and files.'
											: 'Hides it here; Undo brings it back.'}</span
									></span
								></button
							>
						</div>
					{/if}
				</div>
			{/if}
		</div>
	</div>
</div>
