<script lang="ts">
	import type { Component } from 'svelte';
	import type { PanelTone } from '$lib/fleetpanels';

	type Icon = Component<{ class?: string; 'aria-hidden'?: 'true' }>;

	/**
	 * What connects to what, drawn: a chain of places (this ship, the gateway…) and,
	 * at its end, what it reaches (second mates, teams…), each with its state.
	 * Dashed while the link is not made.
	 */
	let {
		label,
		chain,
		branches = [],
		off = false,
		testid = 'panel-map'
	}: {
		label: string;
		chain: { label: string; sub?: string | null; icon: Icon; faint?: boolean }[];
		branches?: { label: string; sub?: string | null; tone: PanelTone; href?: string }[];
		off?: boolean;
		testid?: string;
	} = $props();

	const line = $derived(
		off ? 'border-dashed border-muted-foreground/45' : 'border-solid border-success/55'
	);
	const DOT: Record<PanelTone, string> = {
		ok: 'bg-success',
		need: 'bg-gold',
		idle: 'bg-muted-foreground',
		trouble: 'bg-danger'
	};
</script>

<figure
	class="@container m-0 rounded-lg border bg-card px-4 py-5 sm:px-6"
	aria-label={label}
	data-testid={testid}
	data-off={off ? 'true' : undefined}
>
	<div class="flex flex-col gap-5 @2xl:flex-row @2xl:items-center">
		<ol class="m-0 flex min-w-0 flex-1 list-none items-start p-0">
			{#each chain as node, i (node.label)}
				{@const NodeIcon = node.icon}
				{#if i > 0}
					<li aria-hidden="true" class="mt-6 min-w-3 flex-1 border-t-[1.5px] {line}"></li>
				{/if}
				<li
					class="flex min-w-0 flex-[0_1_9rem] flex-col items-center px-1 text-center"
					data-node={node.label}
				>
					<span
						class="grid size-12 place-items-center rounded-full border bg-background {node.faint
							? 'border-dashed text-muted-foreground'
							: ''}"
					>
						<NodeIcon class="size-5" aria-hidden="true" />
					</span>
					<span class="mt-2 max-w-full text-sm leading-tight font-medium [overflow-wrap:anywhere]"
						>{node.label}</span
					>
					{#if node.sub}<span class="mt-0.5 text-xs text-muted-foreground">{node.sub}</span>{/if}
				</li>
			{/each}
		</ol>
		{#if branches.length}
			<div class="flex items-center">
				<span aria-hidden="true" class="hidden w-6 border-t-[1.5px] @2xl:block {line}"></span>
				<ul
					class="m-0 flex w-full list-none flex-col gap-2 border-l-[1.5px] p-0 pl-4 @2xl:w-72 {line}"
				>
					{#each branches as b (b.label)}
						<li data-branch={b.label} data-tone={b.tone}>
							<svelte:element
								this={b.href ? 'a' : 'span'}
								href={b.href}
								class="flex items-start gap-2.5 rounded-lg border bg-background px-3 py-2 {b.tone ===
								'need'
									? 'border-gold/55'
									: ''} {b.href ? 'hover:bg-muted/40' : ''}"
							>
								<span class="mt-1.5 size-2 shrink-0 rounded-full {DOT[b.tone]}" aria-hidden="true"
								></span>
								<span class="min-w-0">
									<span class="block truncate text-sm font-medium">{b.label}</span>
									{#if b.sub}<span class="block truncate text-xs text-muted-foreground"
											>{b.sub}</span
										>{/if}
								</span>
							</svelte:element>
						</li>
					{/each}
				</ul>
			</div>
		{/if}
	</div>
</figure>
