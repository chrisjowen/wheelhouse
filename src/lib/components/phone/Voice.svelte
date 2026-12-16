<script lang="ts">
	import { onMount } from 'svelte';
	import { Mic } from '@lucide/svelte';

	/**
	 * Say it instead: the browser's own dictation (Web Speech) types what the captain
	 * says, then Send to Firstmate, Say it again, Edit, or Cancel. Where the browser
	 * can't take dictation it says so and offers the text sheet.
	 */
	let {
		ctx,
		onsend,
		onedit,
		onclose
	}: {
		ctx: string;
		onsend: (text: string) => void;
		onedit: (text: string) => void;
		onclose: () => void;
	} = $props();

	type Recognition = {
		lang: string;
		interimResults: boolean;
		onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
		onerror: ((e: { error: string }) => void) | null;
		onend: (() => void) | null;
		start(): void;
		abort(): void;
	};
	const Speech = () =>
		(
			globalThis as {
				SpeechRecognition?: new () => Recognition;
				webkitSpeechRecognition?: new () => Recognition;
			}
		).SpeechRecognition ??
		(globalThis as { webkitSpeechRecognition?: new () => Recognition }).webkitSpeechRecognition;

	let phase = $state<'listening' | 'heard' | 'none'>('listening');
	let said = $state('');
	let problem = $state<string | null>(null);
	let rec: Recognition | null = null;

	function listen() {
		said = '';
		problem = null;
		const S = Speech();
		if (!S) {
			phase = 'none';
			problem = 'This browser can’t take dictation here. Type it instead.';
			return;
		}
		phase = 'listening';
		try {
			rec = new S();
			rec.lang = navigator.language || 'en-GB';
			rec.interimResults = true;
			rec.onresult = (e) =>
				(said = Array.from(e.results)
					.map((r) => r[0].transcript)
					.join(' ')
					.slice(0, 4000));
			rec.onerror = (e) => {
				if (e.error === 'not-allowed') problem = 'The microphone is blocked for Wheelhouse.';
			};
			rec.onend = () => {
				rec = null;
				phase = said.trim() ? 'heard' : 'none';
				if (!said.trim() && !problem) problem = 'Nothing was heard. Try again, or type it.';
			};
			rec.start();
		} catch {
			phase = 'none';
			problem = 'Dictation couldn’t start. Type it instead.';
		}
	}

	onMount(() => {
		listen();
		return () => rec?.abort();
	});
</script>

<div class="voice" class:listening={phase === 'listening'} role="dialog" aria-label="Say it">
	<span class="caps">{ctx}</span>
	<button type="button" class="vmic" aria-label="Listen again" onclick={listen}
		><Mic size={44} aria-hidden="true" /></button
	>
	<div class="state">
		{phase === 'listening' ? 'Listening…' : phase === 'heard' ? 'Is that right?' : (problem ?? '')}
	</div>
	<div class="said">{said}</div>
	<div class="vopts">
		{#if phase === 'heard'}
			<button type="button" class="btn big gold" onclick={() => onsend(said)}
				>Send to Firstmate</button
			>
			<div class="row2">
				<button type="button" class="btn" onclick={listen}>Say it again</button>
				<button type="button" class="btn" onclick={() => onedit(said)}>Edit</button>
			</div>
		{:else if phase === 'none'}
			<button type="button" class="btn big" onclick={() => onedit(said)}>Type it instead</button>
		{/if}
		<button type="button" class="btn" onclick={onclose}>Cancel</button>
	</div>
</div>
