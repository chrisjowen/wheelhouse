<script lang="ts">
	/** A row of counts at a glance; one may be amber when it waits on the captain. */
	let {
		items,
		testid = 'panel-counts'
	}: {
		items: { n: number | string; label: string; need?: boolean }[];
		testid?: string;
	} = $props();
</script>

<dl
	class="grid divide-x divide-hair"
	style="grid-template-columns: repeat({items.length}, minmax(0, 1fr))"
	data-testid={testid}
>
	{#each items as item (item.label)}
		<div
			class="flex flex-col-reverse items-center px-2 py-4 text-center"
			data-need={item.need && Number(item.n) > 0 ? 'true' : undefined}
		>
			<dt
				class="mt-1.5 text-xs {item.need && Number(item.n) > 0
					? 'text-gold'
					: 'text-muted-foreground'}"
			>
				{item.label}
			</dt>
			<dd
				class="font-title text-3xl leading-none tabular-nums {item.need && Number(item.n) > 0
					? 'text-gold'
					: ''}"
			>
				{item.n}
			</dd>
		</div>
	{/each}
</dl>
