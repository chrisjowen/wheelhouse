<script lang="ts">
	import { Check } from '@lucide/svelte';
	import type { KnowledgeSetupStep, SetupStepState } from '$lib/knowledge';

	/** The guided setup's steps across the top: each a link, the current one marked, the done ones ticked. */
	let { steps, current }: { steps: SetupStepState[]; current: KnowledgeSetupStep } = $props();
</script>

<nav
	class="mt-6 flex overflow-hidden rounded-lg border bg-card"
	aria-label="Setup steps"
	data-testid="knowledge-step-rail"
>
	{#each steps as s, i (s.step)}
		<a
			href="/fleet/knowledge/setup?step={s.step}"
			class={[
				'flex min-w-0 flex-1 items-center gap-2.5 border-r border-hair px-3 py-3 text-sm last:border-r-0',
				s.step === current
					? 'bg-muted/50 text-foreground shadow-[inset_0_-2px_0_var(--color-gold)]'
					: s.state === 'done'
						? 'text-foreground/80'
						: 'text-muted-foreground'
			]}
			aria-current={s.step === current ? 'step' : undefined}
		>
			<span
				class={[
					'grid size-6 shrink-0 place-items-center rounded-full border text-xs',
					s.state === 'done'
						? 'border-success/35 bg-success/10 text-success'
						: s.step === current
							? 'border-gold text-gold'
							: 'border-hair'
				]}
				aria-hidden="true"
				>{#if s.state === 'done'}<Check class="size-3.5" />{:else}{i + 1}{/if}</span
			>
			<span class="truncate max-md:sr-only">{s.title}</span>
		</a>
	{/each}
</nav>
