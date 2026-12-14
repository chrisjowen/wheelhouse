<script lang="ts">
	/**
	 * Tell the fleet, from a focused task (docs/notifications.md, "Sending by hand"): what
	 * kind of notification, who it is for (the fleet, people by login, or a team) and a
	 * note, sent as the captain with the task (and its PR) attached. It reaches each
	 * recipient's Fleet thread as a card they can hand to their Firstmate.
	 */
	import { Megaphone } from '@lucide/svelte';
	import { sendNotification } from '$lib/client/notifications.svelte';
	import {
		KIND_WORDS,
		parseRecipients,
		SENDABLE_KINDS,
		titleBody,
		toWords,
		type NotifyKind
	} from '$lib/notifications';
	import type { TaskSummary } from '$lib/types';

	let {
		open = $bindable(false),
		task,
		token = ''
	}: { open?: boolean; task: TaskSummary | null; token?: string } = $props();

	let dialog = $state<HTMLDialogElement | null>(null);
	let kind = $state<NotifyKind>('review');
	let to = $state('fleet');
	let note = $state('');
	let busy = $state(false);
	let error = $state<string | null>(null);
	let sent = $state<string | null>(null);

	$effect(() => {
		if (!dialog) return;
		if (open && !dialog.open) {
			sent = null;
			error = null;
			kind = task?.pr ? 'review' : 'note';
			dialog.showModal();
		} else if (!open && dialog.open) dialog.close();
	});

	const recipients = $derived(parseRecipients(to));
	const TITLES: Record<string, (t: string) => string> = {
		review: (t) => `Review: ${t}`,
		question: (t) => `A question about ${t}`,
		waiting: (t) => `Blocked: ${t}`,
		alert: (t) => `Something failed: ${t}`,
		fyi: (t) => `For your information: ${t}`,
		note: (t) => t
	};

	async function submit(e: SubmitEvent) {
		e.preventDefault();
		if (!task || !recipients || busy) return;
		busy = true;
		error = null;
		const written = note.trim();
		const head = TITLES[kind](task.shortTitle);
		const { title, body } =
			written && kind === 'note' ? titleBody(written) : { title: head, body: written };
		const pr = task.pr?.url && /github\.com\/[^/]+\/[^/]+\/pull\/(\d+)/.exec(task.pr.url);
		const r = await sendNotification(
			{
				kind,
				to: recipients,
				title: title.slice(0, 120),
				body,
				about: {
					task: {
						id: task.id,
						title: task.shortTitle,
						...(task.projectId !== 'unassigned' ? { project: task.projectId } : {})
					},
					...(pr && task.pr
						? {
								pr: {
									url: task.pr.url,
									repo: task.pr.url.split('/').slice(3, 5).join('/'),
									number: Number(pr[1]),
									title: task.shortTitle
								}
							}
						: {})
				},
				via: 'manual'
			},
			token
		);
		busy = false;
		if (!r.ok) {
			error = r.error;
			return;
		}
		sent = `Sent to ${toWords(recipients)}.`;
		note = '';
	}
	const field = 'w-full rounded-md border bg-background px-2.5 py-2 text-sm max-md:min-h-11';
</script>

<dialog
	bind:this={dialog}
	class="m-auto w-[min(94vw,30rem)] max-w-none rounded-xl border bg-background p-0 text-foreground shadow-xl backdrop:bg-black/50 max-sm:mb-0 max-sm:w-full max-sm:rounded-b-none"
	aria-labelledby="tell-fleet-title"
	onclose={() => (open = false)}
	onclick={(e) => e.target === dialog && !busy && (open = false)}
	data-tell-fleet
>
	{#if open && task}
		<form class="grid gap-4 px-5 pt-4 pb-5" onsubmit={submit}>
			<div class="flex items-start gap-3">
				<Megaphone class="mt-1 size-5 shrink-0 text-brass" aria-hidden="true" />
				<div class="min-w-0">
					<h2 id="tell-fleet-title" class="font-title text-xl">Tell the fleet</h2>
					<p class="truncate text-sm text-muted-foreground">About {task.shortTitle}</p>
				</div>
			</div>
			<label class="grid gap-1.5">
				<span class="mono-label">As</span>
				<select class={field} bind:value={kind}>
					{#each SENDABLE_KINDS as k (k)}<option value={k}>{KIND_WORDS[k].name}</option>{/each}
				</select>
			</label>
			<label class="grid gap-1.5">
				<span class="mono-label">To</span>
				<input
					class={field}
					bind:value={to}
					placeholder="fleet, maya, jonas, or team:platform"
					autocomplete="off"
					aria-invalid={!recipients}
				/>
				<span class="text-xs {recipients ? 'text-muted-foreground' : 'text-danger'}"
					>{recipients
						? `Goes to ${toWords(recipients)}.`
						: 'Say fleet, people by login (maya, jonas), or team:<name>.'}</span
				>
			</label>
			<label class="grid gap-1.5">
				<span class="mono-label">Note</span>
				<textarea
					class="{field} min-h-20"
					bind:value={note}
					maxlength="1000"
					placeholder={kind === 'note'
						? 'What do you want to tell them?'
						: 'Anything to add (optional)'}></textarea>
			</label>
			{#if error}<p class="text-sm text-danger" role="alert">{error}</p>{/if}
			{#if sent}<p class="text-sm text-teal" role="status" data-tell-fleet-sent>{sent}</p>{/if}
			<div class="flex flex-wrap justify-end gap-2">
				<button
					type="button"
					class="min-h-9 cursor-pointer rounded-md border px-3 text-sm hover:bg-muted max-md:min-h-11"
					onclick={() => (open = false)}>{sent ? 'Done' : 'Cancel'}</button
				>
				<button
					type="submit"
					class="min-h-9 cursor-pointer rounded-md bg-foreground px-3 text-sm font-medium text-background disabled:opacity-60 max-md:min-h-11"
					disabled={busy || !recipients || (kind === 'note' && !note.trim())}
					data-tell-fleet-send>Send</button
				>
			</div>
		</form>
	{/if}
</dialog>
