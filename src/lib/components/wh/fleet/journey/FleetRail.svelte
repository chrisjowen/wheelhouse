<script lang="ts">
	import { Check } from '@lucide/svelte';

	/**
	 * The three steps to a fleet across the top: connect this Mac, make or join a fleet,
	 * bring the crew. The current one is marked and the ones before it ticked; nothing is
	 * made until the captain chooses.
	 */
	let { step }: { step: 1 | 2 | 3 } = $props();

	const STEPS = [
		{ title: 'Connect this Mac', sub: 'Fleetyard approves it with your passkey' },
		{ title: 'Create or join', sub: 'A fleet for your team, or one you’re invited to' },
		{ title: 'Bring your crew', sub: 'Invite people on Fleetyard' }
	];
</script>

<ol
	class="mt-6 flex overflow-hidden rounded-lg border bg-card"
	aria-label="Steps to a fleet"
	data-testid="fleet-rail"
>
	{#each STEPS as s, i (s.title)}
		{@const n = i + 1}
		<li
			class={[
				'flex min-w-0 flex-1 items-center gap-2.5 border-r border-hair px-3 py-3 text-sm last:border-r-0',
				n === step
					? 'bg-muted/50 text-foreground shadow-[inset_0_-2px_0_var(--color-gold)]'
					: n < step
						? 'text-foreground/80'
						: 'text-muted-foreground'
			]}
			aria-current={n === step ? 'step' : undefined}
			data-state={n < step ? 'done' : n === step ? 'current' : 'next'}
		>
			<span
				class={[
					'grid size-6 shrink-0 place-items-center rounded-full border text-xs',
					n < step
						? 'border-success/35 bg-success/10 text-success'
						: n === step
							? 'border-gold text-gold'
							: 'border-hair'
				]}
				aria-hidden="true"
				>{#if n < step}<Check class="size-3.5" />{:else}{n}{/if}</span
			>
			<span class="min-w-0 max-md:sr-only">
				<span class="block truncate">{s.title}</span>
				<span class="block truncate text-xs text-muted-foreground">{s.sub}</span>
			</span>
		</li>
	{/each}
</ol>
