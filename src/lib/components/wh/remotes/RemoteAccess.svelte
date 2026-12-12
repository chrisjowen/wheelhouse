<script lang="ts">
	import { KeyRound, Laptop, LockKeyhole, Pause, Play } from '@lucide/svelte';
	import { tick } from 'svelte';
	import { page } from '$app/state';
	import { SESSION_HEADER } from '$lib/client/messages';
	import { poll } from '$lib/console';
	import type { CloudView } from '$lib/cloud';
	import { ago } from '$lib/format';
	import { Button } from '$lib/components/ui/button';
	import PanelDetails from '$lib/components/wh/fleet/panels/PanelDetails.svelte';
	import RemoteMap from './RemoteMap.svelte';
	import RemoteSecurity from './RemoteSecurity.svelte';

	/**
	 * Fleet's Remote control card, reaching this ship: whether remote control is on, with Pause and
	 * Resume (a Mac not connected yet is sent to connect on Fleet first; a
	 * pairing started elsewhere, by its code, still shows here until it ends); the path a
	 * browser takes to it, dashed while paused; the passkeys and device that keep it safe; the
	 * latest sessions; and the security details (the key, the passkeys and any change of them
	 * the gateway asked for, revoking), folded away unless something waits on the captain
	 * there. Wheelhouse keeps it up while `wheelhouse open` runs, and a Start left on resumes
	 * when Wheelhouse opens again. These pages answer only on this machine, never through the
	 * cloud.
	 */
	let {
		view: initial,
		gateway,
		onview
	}: {
		view: CloudView;
		/** The gateway's name, as Fleet's Gateway card calls it, or its host. */
		gateway: string;
		/** Told each newer view, for Fleet's chart and chips. */
		onview?: (view: CloudView) => void;
	} = $props();

	let fresh = $state<CloudView | null>(null);
	const view = $derived(fresh ?? initial);
	$effect(() => {
		if (fresh) onview?.(fresh);
	});
	let busy = $state<string | null>(null);
	let error = $state('');
	let note = $state('');
	let now = $state(Date.now());
	let detailsOpen = $state(false);
	let allSessions = $state(false);

	const pairing = $derived(view.pairing && !view.pairing.error ? view.pairing : null);
	/** Started (or pairing): the button pauses it (or cancels the pairing); else it starts it. */
	const running = $derived(!!pairing || (view.enabled && view.started && !!view.device));
	const online = $derived(view.enabled && view.started && !!view.device && view.state === 'online');
	const pending = $derived(view.device?.pending ?? null);
	/** Something in the security details waits on the captain: open them. */
	$effect(() => {
		if (pending) detailsOpen = true;
	});

	const headline = $derived(
		pairing
			? 'Waiting for approval'
			: online
				? 'Remote control is on'
				: view.state === 'connecting' && running
					? 'Remote control is connecting'
					: view.state === 'not-running'
						? 'Remote control is on, not connected'
						: view.state === 'stopped'
							? 'Remote control stopped'
							: !view.device
								? 'This Mac is not connected yet'
								: 'Remote control is paused'
	);
	const tone = $derived(
		online
			? 'ok'
			: pairing || (running && view.state !== 'stopped')
				? 'need'
				: view.state === 'stopped'
					? 'trouble'
					: 'idle'
	);
	const SHOWN = 3;
	const sessions = $derived(
		[...view.sessions].sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt))
	);
	const initials = (name: string) =>
		name
			.split(/\s+/)
			.filter(Boolean)
			.slice(0, 2)
			.map((w) => w[0]!.toUpperCase())
			.join('') || '?';

	async function read() {
		now = Date.now();
		try {
			const r = await fetch('/api/cloud');
			if (r.ok) fresh = (await r.json()) as CloudView;
		} catch {
			// keep the last view; the next look may work
		}
	}

	async function act(action: string, extra: Record<string, unknown> = {}) {
		busy = action;
		error = '';
		note = '';
		try {
			const r = await fetch('/api/cloud', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					[SESSION_HEADER]: page.data.sessionToken as string
				},
				body: JSON.stringify({ action, ...extra })
			});
			const body = (await r.json().catch(() => null)) as {
				message?: string;
				view?: CloudView;
				note?: string | null;
			} | null;
			if (!r.ok) {
				error = body?.message ?? `Wheelhouse could not do that (${r.status}).`;
				return;
			}
			if (body?.view) fresh = body.view;
			note = body?.note ?? '';
		} catch {
			error = 'Wheelhouse could not be reached. Try again.';
		} finally {
			busy = null;
			now = Date.now();
		}
	}

	// Look again every few seconds (each second while pairing), so an approval and the connection
	// show up; not while the tab is hidden, and at once when it is shown again.
	$effect(() =>
		poll({
			load: read,
			intervalMs: pairing ? 1000 : view.state === 'online' ? 10_000 : 3000,
			immediate: false,
			onresult: () => {},
			onerror: () => {},
			doc: document
		})
	);

	async function manage() {
		detailsOpen = true;
		await tick();
		document.getElementById('remote-controls')?.scrollIntoView({ block: 'start' });
	}
</script>

<div class="flex flex-col gap-5">
	<div class="min-w-0">
		<section
			class="flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3 {tone === 'ok'
				? 'border-teal/40 bg-gradient-to-r from-teal/12 to-teal/3'
				: tone === 'need'
					? 'border-gold/55 bg-gold/8'
					: tone === 'trouble'
						? 'border-danger/40 bg-danger/8'
						: 'bg-card'}"
			aria-label="Remote control"
			data-testid="remotes-status"
			data-state={pairing ? 'pairing' : view.state}
			data-tone={tone}
		>
			<span
				class="size-2.5 shrink-0 rounded-full {tone === 'ok'
					? 'animate-pulse bg-teal'
					: tone === 'need'
						? 'bg-gold'
						: tone === 'trouble'
							? 'bg-danger'
							: 'bg-muted-foreground'}"
				aria-hidden="true"
			></span>
			<span class="min-w-0 flex-1">
				<b class="block text-[1.0625rem] font-medium" data-testid="remote-state">{headline}</b>
				{#if online && view.since}<span class="block text-xs text-muted-foreground"
						>since {ago(view.since, now)}</span
					>{/if}
			</span>
			{#if running}
				<Button
					variant="outline"
					size="sm"
					disabled={busy !== null}
					onclick={() => act('stop')}
					data-testid="remotes-toggle"
					>{#if !pairing}<Pause
							class="size-3"
							fill="currentColor"
							aria-hidden="true"
						/>{/if}{busy === 'stop'
						? pairing
							? 'Cancelling…'
							: 'Pausing…'
						: pairing
							? 'Cancel'
							: 'Pause'}</Button
				>
			{:else if !view.device}
				<Button size="sm" href="/fleet?tab=gateway" data-testid="remotes-connect"
					>Connect this Mac →</Button
				>
			{:else}
				<Button
					size="sm"
					disabled={busy !== null}
					onclick={() => act('start')}
					data-testid="remotes-toggle"
					><Play class="size-3" fill="currentColor" aria-hidden="true" />{busy === 'start'
						? 'Resuming…'
						: 'Resume'}</Button
				>
			{/if}
			{#if (view.reason && !pairing) || view.pairing?.error}
				<p
					class="basis-full text-sm break-words {view.pairing?.error || view.state === 'stopped'
						? 'text-danger'
						: 'text-muted-foreground'}"
					role={view.pairing?.error ? 'alert' : undefined}
					data-testid="remotes-reason"
				>
					{view.pairing?.error ?? view.reason}
				</p>
			{/if}
		</section>
		{#if error}<p class="mt-2 text-sm text-danger" role="alert">{error}</p>{/if}
		{#if note}<p class="mt-2 text-sm text-warning" role="status">{note}</p>{/if}

		{#if pairing}
			<section
				class="mt-4 space-y-3 rounded-xl border border-gold/55 bg-gold/8 px-5 py-4 text-sm"
				data-testid="pairing"
			>
				<p class="mono-label text-gold">Needs you</p>
				<p class="font-medium">Pair this machine with {pairing.gateway}</p>
				<ol class="list-decimal space-y-1.5 pl-5">
					<li>
						On a device you trust, open
						<a
							class="break-all underline"
							href={pairing.verificationUri}
							target="_blank"
							rel="noreferrer noopener">{pairing.verificationUri}</a
						> yourself and sign in.
					</li>
					<li>
						Type this code there:
						<code class="rounded bg-muted px-1.5 py-0.5 font-mono text-base" data-testid="pair-code"
							>{pairing.userCode}</code
						>
					</li>
					<li>
						Pick this machine’s fingerprint:
						<code class="font-mono" data-testid="pair-fingerprint">{pairing.fingerprint}</code>
					</li>
				</ol>
				<p class="text-xs text-warning">
					Whoever approves this code can use this machine’s Wheelhouse from anywhere, terminals
					included, so they can run commands here. Type the code yourself, only at the address
					above, and approve only when the fingerprint matches. If someone asked you for the code,
					press Cancel.
				</p>
				<p class="text-xs text-muted-foreground">
					The code works until {new Date(pairing.expiresAt).toLocaleTimeString()}. Approving signs
					with your passkey; this machine then trusts your passkeys and serves only sessions one of
					them signs. Remote access starts once it is approved.
				</p>
			</section>
		{/if}

		<div class="mt-4">
			<RemoteMap {gateway} machine={view.device?.name ?? null} on={online} />
		</div>

		{#if pending}
			<section
				class="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-gold/55 bg-gold/8 px-5 py-3.5"
				data-testid="remotes-pending"
			>
				<span class="min-w-0 flex-1">
					<span class="mono-label text-gold">Needs you</span>
					<span class="mt-1 block font-medium"
						>The gateway asks this machine to trust other passkeys</span
					>
				</span>
				<Button size="sm" onclick={manage}>Review →</Button>
			</section>
		{/if}

		<div class="mt-4 grid gap-2.5 sm:grid-cols-2">
			<div class="flex gap-3.5 rounded-xl border bg-card p-3" data-testid="remotes-passkeys">
				<KeyRound class="mt-0.5 size-5.5 shrink-0 text-muted-foreground" aria-hidden="true" />
				<div class="min-w-0">
					<b class="block font-medium"
						>{view.device?.passkeys?.length === 1 ? 'Trusted passkey' : 'Trusted passkeys'}</b
					>
					<p class="mt-0.5 mb-2 text-[0.8rem] text-muted-foreground">
						{#if !view.device}Set when this Mac connects.
						{:else if view.device.passkeys === null}Not checked: any session the gateway opens is
							served.
						{:else if view.device.passkeys.length === 0}Could not be read: every session is refused.
						{:else if view.device.passkeys.length === 1}Keeps access secure: it signs every session.
						{:else}Keep access secure: {view.device.passkeys.length} sign every session.{/if}
					</p>
					<button class="text-sm font-medium text-gold hover:underline" onclick={manage}
						>Manage →</button
					>
				</div>
			</div>
			<div class="flex gap-3.5 rounded-xl border bg-card p-3" data-testid="remotes-device">
				<Laptop class="mt-0.5 size-5.5 shrink-0 text-muted-foreground" aria-hidden="true" />
				<div class="min-w-0">
					<b class="block font-medium">{view.device ? 'Approved device' : 'Not connected'}</b>
					<p class="mt-0.5 mb-2 text-[0.8rem] break-words text-muted-foreground">
						{#if view.device}This Mac is approved as {view.device.name}.{:else}Connect it to {gateway}
							first.{/if}
					</p>
					<button class="text-sm font-medium text-gold hover:underline" onclick={manage}
						>Manage →</button
					>
				</div>
			</div>
		</div>
	</div>

	<div class="min-w-0">
		<div class="mb-2.5 flex items-baseline justify-between gap-3">
			<h3 class="mono-label">Recent sessions</h3>
			{#if sessions.length}<span class="text-[0.8rem] text-muted-foreground"
					>{allSessions ? sessions.length : Math.min(SHOWN, sessions.length)} of {sessions.length}</span
				>{/if}
		</div>
		{#if sessions.length}
			<div class="overflow-x-auto rounded-xl border bg-card">
				<table class="w-full text-[0.8125rem]" data-testid="remotes-sessions">
					<thead>
						<tr class="border-b text-left">
							<th class="mono-label px-4 py-3 font-medium">User</th>
							<th class="mono-label px-4 py-3 font-medium">Last active</th>
							<th class="mono-label px-4 py-3 font-medium">Requests</th>
						</tr>
					</thead>
					<tbody class="divide-y">
						{#each allSessions ? sessions : sessions.slice(0, SHOWN) as s (s.id)}
							<tr>
								<td class="px-4 py-2.5">
									<span class="flex items-center gap-2.5">
										<span
											class="grid size-6.5 shrink-0 place-items-center rounded-full bg-muted text-[0.625rem] font-semibold text-muted-foreground"
											aria-hidden="true">{initials(s.user || 'Someone')}</span
										>{s.user || 'Someone'}
									</span>
								</td>
								<td class="px-4 py-2.5">{ago(s.lastAt, now)}</td>
								<td class="px-4 py-2.5 tabular-nums">{s.requests.toLocaleString()}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			{#if sessions.length > SHOWN}<p class="mx-0.5 my-3">
					<button
						class="text-sm font-medium text-gold hover:underline"
						onclick={() => (allSessions = !allSessions)}
						>{allSessions ? 'Show the latest 3' : `View all ${sessions.length} sessions →`}</button
					>
				</p>{/if}
		{:else}
			<p class="rounded-xl border bg-card px-4 py-3 text-sm text-muted-foreground">
				No one has opened this machine through the gateway yet.
			</p>
		{/if}

		<PanelDetails
			summary="Security details"
			hint={pending ? 'Needs you' : null}
			icon={LockKeyhole}
			id="remote-controls"
			bind:open={detailsOpen}
			testid="remotes-details"
		>
			<RemoteSecurity {view} {now} {busy} {act} />
		</PanelDetails>
	</div>
</div>
