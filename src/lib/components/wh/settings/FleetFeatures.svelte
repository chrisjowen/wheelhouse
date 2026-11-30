<script lang="ts">
	import { Check, Hourglass, Minus } from '@lucide/svelte';
	import { comingSoon, type FleetView } from '$lib/fleet';

	/**
	 * What this ship may use, as the gateway's fleet document says (Settings → Fleet, and
	 * Fleet → Overview while Fleet is on): what is on, what is off with who switched it off
	 * and the reason they gave, word for word, and what the plan leaves out. What this
	 * Wheelhouse does not offer yet is listed apart, as coming soon, whatever the gateway says.
	 */
	let { view }: { view: FleetView } = $props();

	const offered = $derived(view.features.filter((f) => !comingSoon(f.key)));
	const soon = $derived(view.features.filter((f) => comingSoon(f.key)));
	const on = $derived(offered.filter((f) => f.on));
	const off = $derived(offered.filter((f) => !f.on && f.reason !== 'not_in_plan'));
	const notInPlan = $derived(offered.filter((f) => !f.on && f.reason === 'not_in_plan'));
</script>

<div data-testid="fleet-features">
	<h3 class="font-medium">What this ship may use</h3>
	{#if on.length}
		<ul class="mt-2 grid gap-1.5 text-sm">
			{#each on as f (f.key)}
				<li class="flex items-start gap-2">
					<Check class="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
					<span
						>{f.label}{#if f.note}<span class="ml-1.5 text-muted-foreground">· {f.note}</span
							>{/if}</span
					>
				</li>
			{/each}
		</ul>
	{:else}
		<p class="mt-2 text-sm text-muted-foreground">Nothing yet.</p>
	{/if}
	{#if off.length}
		<h3 class="mt-5 font-medium">Off</h3>
		<ul class="mt-2 grid gap-2 text-sm">
			{#each off as f (f.key)}
				<li class="flex items-start gap-2" data-reason={f.reason}>
					<Minus class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
					<span class="min-w-0">
						<span>{f.label}</span>
						<span class="block text-muted-foreground">{f.note}</span>
						{#if f.why}<span class="block text-muted-foreground italic">“{f.why}”</span>{/if}
					</span>
				</li>
			{/each}
		</ul>
	{/if}
	{#if soon.length}
		<h3 class="mt-5 font-medium">Coming soon</h3>
		<ul
			class="mt-2 grid gap-1.5 text-sm text-muted-foreground"
			data-testid="fleet-coming-soon-list"
		>
			{#each soon as f (f.key)}
				<li class="flex items-start gap-2">
					<Hourglass class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
					<span>{f.label}</span>
				</li>
			{/each}
		</ul>
	{/if}
	{#if notInPlan.length}
		<p class="mt-5 text-xs text-muted-foreground" data-testid="fleet-not-in-plan">
			Not in {view.fleet?.plan ? `the ${view.fleet.plan}` : 'this fleet’s'} plan: {notInPlan
				.map((f) => f.label)
				.join(', ')}.
		</p>
	{/if}
</div>
