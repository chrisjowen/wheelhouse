<script lang="ts">
	import { Check, Lock } from '@lucide/svelte';
	import type { SetupStepState } from '$lib/knowledge';

	/** The guided setup's steps as a checklist: what is done, what to do next, and what waits on someone else. */
	let { steps }: { steps: SetupStepState[] } = $props();

	const next = $derived(steps.find((s) => s.state === 'todo')?.step ?? null);
</script>

<ol class="divide-y divide-hair rounded-lg border bg-card" data-testid="knowledge-checklist">
	{#each steps as s, i (s.step)}
		<li class="flex items-center gap-3.5 px-4 py-3" data-step={s.step} data-state={s.state}>
			<span
				class={[
					'grid size-6 shrink-0 place-items-center rounded-full border text-xs',
					s.state === 'done'
						? 'border-success/35 bg-success/10 text-success'
						: s.step === next
							? 'border-gold text-gold'
							: 'border-hair text-muted-foreground'
				]}
				aria-hidden="true"
			>
				{#if s.state === 'done'}<Check class="size-3.5" />{:else if s.state === 'blocked'}<Lock
						class="size-3"
					/>{:else}{i + 1}{/if}
			</span>
			<div class="min-w-0 flex-1">
				<p class={s.state === 'done' ? 'text-muted-foreground' : 'font-medium'}>{s.title}</p>
				<p class="text-xs text-muted-foreground">{s.detail}</p>
			</div>
			{#if s.step === next}
				<a
					class="shrink-0 rounded-md bg-gold px-3 py-1.5 text-sm font-semibold text-background hover:opacity-90"
					href="/fleet/knowledge/setup?step={s.step}">Do this</a
				>
			{:else}
				<a
					class="shrink-0 text-sm text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
					href="/fleet/knowledge/setup?step={s.step}">{s.state === 'done' ? 'Change' : 'Open'}</a
				>
			{/if}
		</li>
	{/each}
</ol>
