<script lang="ts">
	import { onMount } from 'svelte';
	import {
		ArrowUpRight,
		Check,
		ChevronRight,
		KeyRound,
		Moon,
		Smartphone,
		SquareTerminal,
		Sun
	} from '@lucide/svelte';
	import { setThemeChoice, themeChoice, type ThemeChoice } from '$lib/client/theme.svelte';

	/**
	 * The simple view's menu: the terminal and the vault, Appearance (Light, Dark, or
	 * Match phone, the same setting the full Wheelhouse's switch changes) and the way
	 * to the full Wheelhouse.
	 */
	let {
		full,
		onterminal,
		onvault,
		onclose
	}: { full: string; onterminal: () => void; onvault: () => void; onclose: () => void } = $props();

	let choice = $state<ThemeChoice>('system');
	onMount(() => (choice = themeChoice()));

	const CHOICES: { id: ThemeChoice; label: string; Icon: typeof Sun }[] = [
		{ id: 'light', label: 'Light', Icon: Sun },
		{ id: 'dark', label: 'Dark', Icon: Moon },
		{ id: 'system', label: 'Match phone', Icon: Smartphone }
	];

	function pick(c: ThemeChoice) {
		choice = c;
		setThemeChoice(c);
	}
</script>

<div class="ov">
	<button type="button" class="scrim" aria-label="Close" onclick={onclose}></button>
	<div class="sheet" role="dialog" aria-label="Menu">
		<div class="hd"></div>
		<h2>Wheelhouse</h2>
		<div class="menu">
			<button type="button" class="mrow" onclick={onterminal}
				><SquareTerminal size={19} aria-hidden="true" />Terminal<ChevronRight
					class="chev"
					size={18}
					aria-hidden="true"
				/></button
			>
			<button type="button" class="mrow" onclick={onvault}
				><KeyRound size={19} aria-hidden="true" />Vault<ChevronRight
					class="chev"
					size={18}
					aria-hidden="true"
				/></button
			>
			<a class="mrow" href={full} data-sveltekit-reload
				><ArrowUpRight size={19} aria-hidden="true" />Full Wheelhouse<ChevronRight
					class="chev"
					size={18}
					aria-hidden="true"
				/></a
			>
		</div>
		<div class="sec"><span class="caps">Appearance</span><span class="rule"></span></div>
		<div class="seg" role="radiogroup" aria-label="Appearance">
			{#each CHOICES as c (c.id)}
				<button
					type="button"
					role="radio"
					aria-checked={choice === c.id}
					class:on={choice === c.id}
					onclick={() => pick(c.id)}
				>
					<c.Icon size={19} aria-hidden="true" />{c.label}
					{#if choice === c.id}<Check size={14} class="tick" aria-hidden="true" />{/if}
				</button>
			{/each}
		</div>
		<p>
			{choice === 'system'
				? 'Follows your phone’s dark mode as it changes.'
				: 'The full Wheelhouse uses the same setting.'}
		</p>
	</div>
</div>
