<script lang="ts">
	import { onMount } from 'svelte';
	import { Camera, Image, LoaderCircle, Mic, Paperclip, Send, X } from '@lucide/svelte';
	import { fileSize } from '$lib/chat/attachments';
	import { attachments } from '$lib/client/attach.svelte';
	import { reply } from '$lib/client/simple';
	import { suggestions } from '$lib/phone';
	import type { TvTask } from '$lib/tv';

	/**
	 * A reply to Firstmate from any screen, about the task on screen or not: words,
	 * a suggestion to start from, and files to go with it, taken with the camera, picked
	 * from photos or from files. Each file uploads as soon as it is picked, as the chat's
	 * do (lib/client/attach.svelte.ts); the message names the ones that arrived.
	 */
	let {
		about,
		token,
		initial = '',
		onsent,
		onvoice,
		onclose
	}: {
		about: TvTask | null;
		token: string;
		initial?: string;
		onsent: () => void;
		onvoice: () => void;
		onclose: () => void;
	} = $props();

	let text = $state('');
	let busy = $state(false);
	let error = $state<string | null>(null);
	let area = $state<HTMLTextAreaElement | null>(null);

	onMount(() => {
		text = initial;
		area?.focus();
	});

	function pick(e: Event & { currentTarget: HTMLInputElement }) {
		const files = Array.from(e.currentTarget.files ?? []);
		if (files.length) attachments.add(files, token);
		e.currentTarget.value = '';
	}

	async function send() {
		if (busy || attachments.uploading) return;
		const files = attachments.take();
		if (!text.trim() && !files.length) return;
		busy = true;
		error = null;
		const r = await reply(token, text, about?.id ?? null, files);
		busy = false;
		if (r.ok) {
			text = '';
			onsent();
		} else error = r.message;
	}
</script>

<div class="ov">
	<button type="button" class="scrim" aria-label="Close" onclick={onclose}></button>
	<div class="sheet" role="dialog" aria-label="Reply to Firstmate">
		<div class="hd"></div>
		<h2>{about ? `About “${about.title}”` : 'To Firstmate'}</h2>
		<textarea
			bind:this={area}
			bind:value={text}
			placeholder={about ? 'Write about this task…' : 'Write to Firstmate…'}
			maxlength="4000"></textarea>
		<div class="chips">
			{#each suggestions(about) as s (s)}
				<button type="button" class="chip" onclick={() => (text = s)}>{s}</button>
			{/each}
		</div>
		<div class="attach">
			<label class="btn"
				><Camera size={17} aria-hidden="true" />Camera<input
					type="file"
					accept="image/*"
					capture="environment"
					hidden
					onchange={pick}
				/></label
			>
			<label class="btn"
				><Image size={17} aria-hidden="true" />Photos<input
					type="file"
					accept="image/*,video/*"
					multiple
					hidden
					onchange={pick}
				/></label
			>
			<label class="btn"
				><Paperclip size={17} aria-hidden="true" />Files<input
					type="file"
					multiple
					hidden
					onchange={pick}
				/></label
			>
		</div>
		{#if attachments.drafts.length}
			<div class="files">
				{#each attachments.drafts as d (d.id)}
					<span class="file" class:failed={d.state === 'failed'}>
						{#if d.preview}<img src={d.preview} alt="" />{/if}
						<span
							><span class="nm" style="display:block">{d.name}</span><small
								>{d.state === 'uploading'
									? `Uploading ${Math.round(d.progress * 100)}%`
									: d.state === 'failed'
										? d.error
										: fileSize(d.size)}</small
							></span
						>
						<button
							type="button"
							class="x"
							aria-label="Remove {d.name}"
							onclick={() => attachments.remove(d.id)}><X size={16} aria-hidden="true" /></button
						>
					</span>
				{/each}
			</div>
		{/if}
		<div class="opts">
			<button
				type="button"
				class="btn big gold"
				disabled={busy || attachments.uploading || (!text.trim() && !attachments.ready)}
				onclick={send}
			>
				{#if busy || attachments.uploading}<LoaderCircle
						size={18}
						class="animate-spin"
						aria-hidden="true"
					/>{:else}<Send size={18} aria-hidden="true" />{/if}Send to Firstmate
			</button>
			<button type="button" class="btn" onclick={onvoice}
				><Mic size={17} aria-hidden="true" />Say it instead</button
			>
		</div>
		{#if error}<p class="err" role="alert">{error}</p>{/if}
	</div>
</div>
