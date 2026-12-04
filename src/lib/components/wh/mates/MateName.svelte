<script lang="ts">
	import { tick } from 'svelte';
	import { LoaderCircle, Pencil } from '@lucide/svelte';
	import { page } from '$app/state';
	import { mateNames, renameMate } from '$lib/client/matenames.svelte';
	import { MATE_NAME_MAX } from '$lib/matenames';

	/**
	 * A second mate's name as its card's heading, and Rename: its id is its real
	 * name and leads; the captain may give it an alias, shown after the id wherever
	 * Wheelhouse shows that second mate, or clear it. Only Wheelhouse keeps the
	 * alias; the id, its home, its task ids and every link stay as they are.
	 * `compact`: a list row's heading (Settings → Firstmate) rather than a card's.
	 */
	let { id, compact = false }: { id: string; compact?: boolean } = $props();

	const alias = $derived(mateNames.names[id] ?? null);
	let editing = $state(false);
	let draft = $state('');
	let busy = $state(false);
	let failed = $state<string | null>(null);
	let input = $state<HTMLInputElement | null>(null);

	async function edit() {
		draft = alias ?? '';
		failed = null;
		editing = true;
		await tick();
		input?.focus();
		input?.select();
	}

	async function save(value: string) {
		busy = true;
		failed = await renameMate((page.data.sessionToken as string | undefined) ?? '', id, value);
		busy = false;
		if (!failed) editing = false;
	}

	function keydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			e.preventDefault();
			editing = false;
		}
	}
</script>

{#if editing}
	<form
		class="flex flex-wrap items-center gap-2"
		aria-label="Rename {id}"
		data-testid="mate-rename-form"
		onsubmit={(e) => {
			e.preventDefault();
			void save(draft);
		}}
	>
		<input
			bind:this={input}
			bind:value={draft}
			onkeydown={keydown}
			maxlength={MATE_NAME_MAX}
			placeholder="An alias for {id}"
			aria-label="Alias for {id}"
			class="h-9 w-64 max-w-full rounded-md border bg-background px-2.5 text-base"
			data-testid="mate-rename-input"
		/>
		<button
			type="submit"
			class="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-2.5 text-sm text-primary-foreground hover:opacity-90 disabled:opacity-60"
			disabled={busy}
			data-testid="mate-rename-save"
			>{#if busy}<LoaderCircle class="size-3.5 animate-spin" aria-hidden="true" />{/if}Save</button
		>
		{#if alias}
			<button
				type="button"
				class="inline-flex h-8 items-center rounded-md border px-2.5 text-sm hover:bg-muted disabled:opacity-60"
				disabled={busy}
				onclick={() => save('')}
				data-testid="mate-rename-clear">Remove the alias</button
			>
		{/if}
		<button
			type="button"
			class="inline-flex h-8 items-center rounded-md px-2.5 text-sm text-muted-foreground hover:bg-muted"
			disabled={busy}
			onclick={() => (editing = false)}>Cancel</button
		>
		<span class="basis-full text-xs text-muted-foreground"
			>Shown after <span class="font-mono">{id}</span>, in Wheelhouse only. It stays
			<span class="font-mono">{id}</span> in its tasks, links and Firstmate’s records.</span
		>
		{#if failed}<span class="basis-full text-sm text-danger" role="alert">{failed}</span>{/if}
	</form>
{:else}
	<svelte:element
		this={compact ? 'h3' : 'h2'}
		class="min-w-0 {compact ? 'font-semibold' : 'text-xl'}"
		title={alias ? `${id}, also called ${alias}` : id}
		><span data-testid="mate-name">{id}</span>{#if alias}<span
				class="font-normal text-muted-foreground"
				data-testid="mate-alias">{` · ${alias}`}</span
			>{/if}</svelte:element
	>
	<button
		type="button"
		class="inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
		onclick={edit}
		aria-label="Rename {id}"
		title={alias ? 'Change or remove its alias' : 'Give it an alias'}
		data-testid="mate-rename"><Pencil class="size-3.5" aria-hidden="true" />Rename</button
	>
{/if}
