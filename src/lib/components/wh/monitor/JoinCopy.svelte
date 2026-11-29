<script lang="ts">
	import { onDestroy } from 'svelte';
	import { Check, Copy } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import { joinCommand, type Join } from '$lib/monitor';

	/**
	 * Join: copies the command that attaches to a session or agent, to paste
	 * into a terminal. The page cannot run anything on this computer, so this
	 * never does more than copy. The command is built again here from the join
	 * the server described ($lib/monitor), and one that is not safe gets its
	 * reason instead of a button.
	 */
	let { join }: { join: Join } = $props();

	const made = $derived(joinCommand(join));
	let state = $state<'idle' | 'copied' | 'failed'>('idle');
	let timer: ReturnType<typeof setTimeout> | undefined;

	async function copy() {
		if (!made) return;
		try {
			await navigator.clipboard.writeText(made.command);
			state = 'copied';
			clearTimeout(timer);
			timer = setTimeout(() => (state = 'idle'), 1600);
		} catch {
			// The clipboard is unavailable here (a page that is not secure): the command is shown to select.
			state = 'failed';
		}
	}

	onDestroy(() => clearTimeout(timer));
</script>

{#if made}
	<div class="flex shrink-0 flex-col items-end gap-1">
		<Button
			size="xs"
			variant="outline"
			title="{made.hint}: {made.command}"
			aria-label="Copy the join command: {made.command}"
			onclick={copy}
		>
			{#if state === 'copied'}<Check />Copied{:else}<Copy />Join{/if}
		</Button>
		{#if state === 'failed'}
			<code class="max-w-64 font-mono text-xs break-all text-muted-foreground select-all"
				>{made.command}</code
			>
		{/if}
	</div>
{:else}
	<span
		class="max-w-48 shrink-0 text-right text-xs text-muted-foreground"
		title={join.kind === 'none' ? join.reason : 'Nothing safe to copy for this one.'}
		>No join offered</span
	>
{/if}
