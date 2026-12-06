<script lang="ts">
	import { Search } from '@lucide/svelte';

	/**
	 * Ask the team's knowledge: a question goes to the Ask page, which shows the records the
	 * team's Docket holds for it. Suggested questions are one click each.
	 */
	let {
		team,
		q = '',
		suggestions = [],
		big = false
	}: { team: string; q?: string; suggestions?: string[]; big?: boolean } = $props();
	const action = $derived(`/fleet/knowledge/${encodeURIComponent(team)}/ask`);
</script>

<div data-testid="knowledge-ask">
	<form method="GET" {action} class="flex gap-2" data-sveltekit-keepfocus>
		<label class="relative min-w-0 flex-1">
			<span class="sr-only">Ask the team’s knowledge</span>
			<Search
				class={[
					'pointer-events-none absolute top-1/2 -translate-y-1/2 text-muted-foreground',
					big ? 'left-3.5 size-5' : 'left-2.5 size-4'
				]}
				aria-hidden="true"
			/>
			<input
				name="q"
				value={q}
				maxlength="300"
				placeholder="Ask what the team knows: what calls what, who owns it, where it runs"
				class={[
					'w-full rounded-lg border border-input bg-card text-foreground shadow-xs focus:border-gold focus:outline-none',
					big ? 'h-12 pr-3 pl-11 text-base' : 'h-9 pr-2 pl-8 text-sm'
				]}
			/>
		</label>
		<button
			type="submit"
			class={[
				'shrink-0 rounded-lg bg-gold font-semibold text-background hover:opacity-90',
				big ? 'px-5 text-sm' : 'px-3 text-sm'
			]}>Ask</button
		>
	</form>
	{#if suggestions.length}
		<ul class="mt-2.5 flex flex-wrap gap-2" aria-label="Try asking">
			{#each suggestions as s (s)}
				<li>
					<a
						class="inline-block rounded-full border bg-card px-3 py-1 text-xs text-muted-foreground hover:border-gold/60 hover:text-foreground"
						href="{action}?q={encodeURIComponent(s)}">{s}</a
					>
				</li>
			{/each}
		</ul>
	{/if}
</div>
