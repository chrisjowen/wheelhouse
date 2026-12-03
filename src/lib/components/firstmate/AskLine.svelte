<script lang="ts">
	/**
	 * Where an ask to Firstmate from Soundings stands, in one line: sending,
	 * sent, Firstmate has it, its reply, or plainly that no answer has come
	 * (lib/chat/soundings.ts, askStatus).
	 */
	import { CircleAlert, CircleCheck, CircleX, LoaderCircle } from '@lucide/svelte';
	import type { AskStatus } from '$lib/chat/soundings';

	let { status }: { status: AskStatus } = $props();
</script>

<p
	class="flex items-start gap-1.5 text-xs {status.tone === 'fail'
		? 'text-danger'
		: status.tone === 'warn'
			? 'font-medium text-warning'
			: 'text-muted-foreground'}"
	role="status"
	data-ask-state={status.state}
>
	{#if status.tone === 'fail'}<CircleX
			class="mt-px size-3.5 shrink-0"
			aria-hidden="true"
		/>{:else if status.tone === 'warn'}<CircleAlert
			class="mt-px size-3.5 shrink-0"
			aria-hidden="true"
		/>{:else if status.tone === 'ok'}<CircleCheck
			class="mt-px size-3.5 shrink-0 text-success"
			aria-hidden="true"
		/>{:else}<LoaderCircle
			class="mt-0.5 size-3 shrink-0 animate-spin"
			aria-hidden="true"
		/>{/if}<span>{status.text}</span>
</p>
{#if status.reply}
	<p class="mt-2 rounded-md bg-muted px-3 py-2 text-sm leading-relaxed whitespace-pre-line">
		<span class="font-medium">Firstmate:</span>
		{status.reply}
	</p>
{/if}
