<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { AArrowDown, AArrowUp, ChevronLeft, RotateCw, TextWrap } from '@lucide/svelte';
	import { CONSOLE_POLL_MS, pollTaskOutput } from '$lib/console';
	import type { TerminalTarget } from '$lib/phone';
	import type { TaskOutput } from '$lib/types';
	import Terminal from '$lib/components/firstmate/Terminal.svelte';

	/**
	 * A roomy terminal on the phone, over the whole screen: Firstmate's own session,
	 * live, to type into (lib/components/firstmate/Terminal.svelte, with its key bar);
	 * or a task's worker console, read only, with its last 200 lines to scroll back
	 * through, following the newest only while the captain is at the bottom. The text
	 * size goes up and down and is remembered; the console wraps or scrolls sideways;
	 * Landscape asks the phone to turn the screen where it can (full screen first).
	 */
	let {
		target,
		token,
		claudeKeys = true,
		onclose
	}: {
		target: TerminalTarget;
		token: string;
		claudeKeys?: boolean;
		onclose: () => void;
	} = $props();

	const SIZE_KEY = 'wheelhouse-phone-terminal-size';
	const LINES = 200;
	let size = $state(14);
	let wrap = $state(false);
	let out = $state<TaskOutput | null>(null);
	let failed = $state(false);
	let pre = $state<HTMLPreElement | null>(null);
	let following = true;
	let landscape = $state(false);
	const canTurn = typeof screen !== 'undefined' && 'orientation' in screen;

	function resize(by: number) {
		size = Math.max(10, Math.min(24, size + by));
		try {
			localStorage.setItem(SIZE_KEY, String(size));
		} catch {
			// kept for this page only
		}
	}

	async function turn() {
		const o = screen.orientation as ScreenOrientation & {
			lock?: (o: 'landscape' | 'portrait') => Promise<void>;
		};
		try {
			if (!landscape) {
				if (!document.fullscreenElement) await document.documentElement.requestFullscreen?.();
				await o.lock?.('landscape');
				landscape = true;
			} else {
				o.unlock?.();
				if (document.fullscreenElement) await document.exitFullscreen();
				landscape = false;
			}
		} catch {
			landscape = false;
		}
	}

	onMount(() => {
		try {
			const saved = Number(localStorage.getItem(SIZE_KEY));
			if (saved >= 10 && saved <= 24) size = saved;
		} catch {
			// no storage: the default size
		}
		const stop =
			target.kind === 'task'
				? pollTaskOutput(target.id, LINES, CONSOLE_POLL_MS.full, {
						onresult: (o) => {
							out = o;
							failed = false;
							void follow();
						},
						onerror: () => (failed = true)
					})
				: () => {};
		return () => {
			stop();
			if (landscape) {
				(screen.orientation as ScreenOrientation & { unlock?: () => void }).unlock?.();
				if (document.fullscreenElement) void document.exitFullscreen();
			}
		};
	});

	async function follow() {
		if (!following) return;
		await tick();
		if (pre) pre.scrollTop = pre.scrollHeight;
	}
</script>

<div class="fullscr" role="dialog" aria-label="Terminal">
	<div class="fstop">
		<button type="button" class="pill icon" aria-label="Close the terminal" onclick={onclose}
			><ChevronLeft size={18} aria-hidden="true" /></button
		>
		<span class="u"
			><b>{target.kind === 'task' ? target.title : 'Firstmate’s terminal'}</b>{target.kind ===
			'task'
				? 'Worker console · read only'
				: 'Live · what you type goes to Firstmate’s session'}</span
		>
		<span class="termtools">
			<button type="button" class="round" aria-label="Smaller text" onclick={() => resize(-1)}
				><AArrowDown size={17} aria-hidden="true" /></button
			>
			<button type="button" class="round" aria-label="Larger text" onclick={() => resize(1)}
				><AArrowUp size={17} aria-hidden="true" /></button
			>
			{#if target.kind === 'task'}
				<button
					type="button"
					class="round"
					class:on={wrap}
					aria-pressed={wrap}
					aria-label="Wrap long lines"
					onclick={() => (wrap = !wrap)}><TextWrap size={17} aria-hidden="true" /></button
				>
			{/if}
			{#if canTurn}
				<button
					type="button"
					class="round"
					class:on={landscape}
					aria-pressed={landscape}
					aria-label="Landscape"
					onclick={turn}><RotateCw size={17} aria-hidden="true" /></button
				>
			{/if}
		</span>
	</div>
	<div class="term">
		{#if target.kind === 'firstmate'}
			<div class="live-term">
				<Terminal {token} {claudeKeys} fontSize={size} />
			</div>
		{:else}
			<pre
				bind:this={pre}
				class:wrap
				style="font-size:{size}px"
				onscroll={() => {
					if (pre) following = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 24;
				}}>{#if out?.available}{out.lines.join('\n')}{/if}</pre>
			{#if failed}<div class="note">The console can’t be read right now. Trying again…</div>
			{:else if out && !out.available}<div class="note">{out.reason}</div>
			{:else if !out}<div class="note">Reading the console…</div>{/if}
		{/if}
	</div>
</div>
