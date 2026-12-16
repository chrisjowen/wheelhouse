<script lang="ts">
	import type { Snippet } from 'svelte';
	import { HOLD_MS } from '$lib/tv';

	/**
	 * Approve by holding: the button fills while a finger stays on it, says "Keep
	 * holding…", and approves once it has been held HOLD_MS (the TV's OK hold). Let go
	 * early and nothing happens but a reminder (`onshort`). Enter or Space held from a
	 * keyboard works the same way.
	 */
	let {
		onheld,
		onshort,
		disabled = false,
		class: cls = 'gold',
		children
	}: {
		onheld: () => void;
		onshort?: () => void;
		disabled?: boolean;
		class?: string;
		children: Snippet;
	} = $props();

	let p = $state(0);
	let holding = $state(false);
	let start = 0;
	let frame = 0;

	function down(e: Event) {
		if (disabled || holding) return;
		e.preventDefault();
		holding = true;
		start = performance.now();
		const step = (t: number) => {
			if (!holding) return;
			p = Math.min(1, (t - start) / HOLD_MS);
			if (p >= 1) {
				holding = false;
				p = 0;
				onheld();
				return;
			}
			frame = requestAnimationFrame(step);
		};
		frame = requestAnimationFrame(step);
	}

	function up() {
		if (!holding) return;
		holding = false;
		cancelAnimationFrame(frame);
		p = 0;
		onshort?.();
	}
</script>

<button
	type="button"
	class="btn big {cls}"
	class:holding
	{disabled}
	style="--p:{p}"
	onpointerdown={down}
	onpointerup={up}
	onpointerleave={up}
	onpointercancel={up}
	oncontextmenu={(e) => e.preventDefault()}
	onkeydown={(e) => {
		if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) down(e);
	}}
	onkeyup={(e) => {
		if (e.key === 'Enter' || e.key === ' ') up();
	}}
>
	<span class="fill"></span>
	<span class="lab"
		>{#if holding}Keep holding…{:else}{@render children()}{/if}</span
	>
</button>
