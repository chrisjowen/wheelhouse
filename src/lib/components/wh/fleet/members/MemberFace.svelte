<script lang="ts">
	import { initials } from '$lib/fleets';

	/** A member's initials in a circle, with a dot for whether one of their ships is online. */
	let {
		name,
		online,
		size = 'lg'
	}: { name: string; online: boolean; size?: 'lg' | 'md' } = $props();
</script>

<span
	class="relative grid shrink-0 place-items-center rounded-full bg-muted font-semibold text-muted-foreground {size ===
	'lg'
		? 'size-14 text-lg'
		: 'size-11 text-[0.95rem]'}"
	aria-hidden="true"
	>{initials(name)}<span
		class="absolute right-0 bottom-0 rounded-full border-[3px] border-card {size === 'lg'
			? 'size-3.5'
			: 'size-3'} {online ? 'bg-success' : 'bg-muted-foreground/70'}"
	></span></span
>
