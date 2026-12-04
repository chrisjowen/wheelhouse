<script lang="ts">
	/**
	 * One crewmember, drawn from lib/pirates.ts: its two frames swap to animate
	 * the pose, and a crewmember who needs the captain jumps, a gold "!" over its
	 * head. `face` draws the head alone, still, for a portrait. The pose's words
	 * are its label and tooltip, so the state never rests on the picture alone.
	 * Reduced motion keeps every crewmember still on its first frame.
	 */
	import { FACE_BOX, FIGURE_BOX, spriteFrames, type Look, type Pose } from '$lib/pirates';

	let {
		look,
		pose,
		label,
		face = false,
		stagger = 0,
		class: cls = ''
	}: {
		look: Look;
		pose: Pose;
		/** What the pose says, in words (a line's state); none when the words are beside it. */
		label?: string;
		face?: boolean;
		/** Seconds to offset its animation by, so a crew does not move as one. */
		stagger?: number;
		class?: string;
	} = $props();

	const frames = $derived(spriteFrames(look, face ? 'idle' : pose));
	const svg = $derived(
		`<svg viewBox="${face ? FACE_BOX : FIGURE_BOX}" shape-rendering="crispEdges" preserveAspectRatio="xMidYMax meet" aria-hidden="true"><g class="f1">${frames[0]}</g><g class="f2">${frames[1]}</g></svg>`
	);
</script>

<span
	class="crew-avatar {cls}"
	data-crew-avatar={face ? 'face' : pose}
	style:--stagger="{stagger}s"
	role={label ? 'img' : undefined}
	aria-label={label}
	aria-hidden={label ? undefined : 'true'}
	title={label}
>
	{#if pose === 'hail' && !face}<span class="crew-bang" aria-hidden="true">!</span>{/if}
	<!-- eslint-disable-next-line svelte/no-at-html-tags -- our own paths and colours (lib/pirates.ts), never text from anywhere else -->
	{@html svg}
</span>

<style>
	.crew-avatar {
		position: relative;
		display: inline-block;
		flex: none;
	}
	.crew-avatar :global(svg) {
		display: block;
		width: 100%;
		height: 100%;
		overflow: hidden;
	}
	.crew-avatar :global(.f2) {
		opacity: 0;
	}
	/* At ease: blinks now and then. */
	[data-crew-avatar='idle'] :global(.f1) {
		animation: blink-a 3.6s steps(1, end) infinite var(--stagger);
	}
	[data-crew-avatar='idle'] :global(.f2) {
		animation: blink-b 3.6s steps(1, end) infinite var(--stagger);
	}
	/* Hauling, cheering, hailing: two frames back and forth. */
	:is([data-crew-avatar='working'], [data-crew-avatar='done'], [data-crew-avatar='hail'])
		:global(.f1) {
		animation: frame-a var(--frame, 0.7s) steps(1, end) infinite var(--stagger);
	}
	:is([data-crew-avatar='working'], [data-crew-avatar='done'], [data-crew-avatar='hail'])
		:global(.f2) {
		animation: frame-b var(--frame, 0.7s) steps(1, end) infinite var(--stagger);
	}
	[data-crew-avatar='done'] {
		--frame: 0.5s;
	}
	[data-crew-avatar='done'] :global(svg) {
		animation: hop 0.5s ease-in-out infinite;
	}
	/* Needs the captain: jumps, waving its flag. */
	[data-crew-avatar='hail'] {
		--frame: 0.3s;
	}
	[data-crew-avatar='hail'] :global(svg) {
		overflow: visible;
		transform-origin: 50% 100%;
		animation: jump 0.6s cubic-bezier(0.3, 0, 0.4, 1) infinite var(--stagger);
	}
	[data-crew-avatar='fail'] :global(svg) {
		transform-origin: 50% 100%;
		animation: slump 3s ease-in-out infinite;
	}
	.crew-bang {
		position: absolute;
		top: -0.55rem;
		left: 50%;
		z-index: 1;
		width: 0.9rem;
		height: 0.9rem;
		transform: translateX(-50%);
		border-radius: 9999px;
		background: var(--sea);
		box-shadow: 0 0 0 2px var(--card);
		color: var(--on-accent);
		font-size: 0.625rem;
		font-weight: 700;
		line-height: 0.9rem;
		text-align: center;
		pointer-events: none;
	}
	@keyframes blink-a {
		0% {
			opacity: 1;
		}
		95% {
			opacity: 0;
		}
	}
	@keyframes blink-b {
		0% {
			opacity: 0;
		}
		95% {
			opacity: 1;
		}
	}
	@keyframes frame-a {
		0% {
			opacity: 1;
		}
		50% {
			opacity: 0;
		}
	}
	@keyframes frame-b {
		0% {
			opacity: 0;
		}
		50% {
			opacity: 1;
		}
	}
	@keyframes jump {
		0%,
		100% {
			transform: translateY(0) scaleY(1);
		}
		8% {
			transform: translateY(0) scaleY(0.92);
		}
		40% {
			transform: translateY(-26%) scaleY(1.04);
		}
		70% {
			transform: translateY(0) scaleY(1);
		}
	}
	@keyframes hop {
		50% {
			transform: translateY(-7%);
		}
	}
	@keyframes slump {
		50% {
			transform: rotate(-3deg);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.crew-avatar :global(*) {
			animation: none !important;
		}
		.crew-avatar :global(.f1) {
			opacity: 1;
		}
		.crew-avatar :global(.f2) {
			opacity: 0;
		}
	}
</style>
