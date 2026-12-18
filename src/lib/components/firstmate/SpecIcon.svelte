<script lang="ts">
	/**
	 * The New task conversations' two icons, as the captain approved them in the
	 * prototype: a speech bubble with a plus for starting one (`new`), and a pen
	 * on a page for a conversation being specced (`spec`). Lucide's shapes, drawn
	 * as the prototype had them.
	 */
	let { kind, class: klass = '' }: { kind: 'new' | 'spec'; class?: string } = $props();
</script>

<svg
	class={klass}
	viewBox="0 0 24 24"
	fill="none"
	stroke="currentColor"
	stroke-width="2"
	stroke-linecap="round"
	stroke-linejoin="round"
	aria-hidden="true"
	data-spec-icon={kind}
>
	{#if kind === 'new'}
		<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
		<path d="M12 7v6" />
		<path d="M9 10h6" />
	{:else}
		<path
			d="m18 5-2.414-2.414A2 2 0 0 0 14.172 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2"
		/>
		<path
			d="M21.378 12.626a1 1 0 0 0-3.004-3.004l-4.01 4.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z"
		/>
		<path d="M8 18h1" />
	{/if}
</svg>
