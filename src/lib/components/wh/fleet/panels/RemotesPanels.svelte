<script lang="ts">
	import { AppWindow, KeyRound, Laptop, LockKeyhole, ShipWheel } from '@lucide/svelte';
	import { tick } from 'svelte';
	import { page } from '$app/state';
	import { SESSION_HEADER } from '$lib/client/messages';
	import type { CloudView } from '$lib/cloud';
	import { ago } from '$lib/format';
	import { Button } from '$lib/components/ui/button';
	import RemotesPanel from '$lib/components/wh/remotes/RemotesPanel.svelte';
	import PanelDetails from './PanelDetails.svelte';
	import PanelMap from './PanelMap.svelte';

	/**
	 * Settings → Remote access as panels (the `fleetPanels` flag): whether this ship can be
	 * reached, with Start and Stop; the path a browser takes to it; what keeps it
	 * safe; the latest sessions; and every control and detail (pairing, passkeys,
	 * revoking) in the Remotes panel, folded away unless something waits on you there.
	 */
	let { view: initial }: { view: CloudView } = $props();

	let current = $state<CloudView | null>(null);
	const view = $derived(current ?? initial);
	let busy = $state<string | null>(null);
	let error = $state('');
	let revision = $state(0);
	let now = $state(Date.now());
	let detailsOpen = $state(false);

	const pairing = $derived(view.pairing && !view.pairing.error ? view.pairing : null);
	const running = $derived(!!pairing || (view.enabled && view.started && !!view.device));
	const on = $derived(view.enabled && view.started && !!view.device);
	const pending = $derived(view.device?.pending ?? null);
	/** Something in the controls waits on the captain: open them. */
	const waiting = $derived(!!pairing || !!pending);
	$effect(() => {
		if (waiting) detailsOpen = true;
	});
	const gatewayHost = $derived(URL.parse(view.gateway)?.host ?? view.gateway);
	const headline = $derived(
		pairing
			? 'Waiting for approval'
			: on && view.state === 'online'
				? 'Remote access is on'
				: on
					? 'Remote access is connecting'
					: view.state === 'stopped'
						? 'Remote access stopped'
						: 'Remote access is off'
	);
	const tone = $derived(
		on && view.state === 'online'
			? 'ok'
			: pairing || (on && view.state !== 'online')
				? 'need'
				: view.state === 'stopped'
					? 'trouble'
					: 'idle'
	);
	const SHOWN = 3;
	const sessions = $derived(
		[...view.sessions].sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt))
	);

	async function act(action: 'start' | 'stop') {
		busy = action;
		error = '';
		try {
			const r = await fetch('/api/cloud', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					[SESSION_HEADER]: page.data.sessionToken as string
				},
				body: JSON.stringify({ action })
			});
			const body = (await r.json().catch(() => null)) as {
				message?: string;
				view?: CloudView;
			} | null;
			if (!r.ok) {
				error = body?.message ?? `Wheelhouse could not do that (${r.status}).`;
				return;
			}
			if (body?.view) {
				current = body.view;
				// The controls below start again from the new view.
				revision += 1;
			}
		} catch {
			error = 'Wheelhouse could not be reached. Try again.';
		} finally {
			busy = null;
			now = Date.now();
		}
	}

	async function manage() {
		detailsOpen = true;
		await tick();
		document.getElementById('remote-controls')?.scrollIntoView({ block: 'start' });
	}
</script>

<div class="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
	<div class="min-w-0">
		<section
			class="flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3.5 sm:px-5 {tone === 'ok'
				? 'border-success/35 bg-success/8'
				: tone === 'need'
					? 'border-gold/55 bg-gold/8'
					: tone === 'trouble'
						? 'border-danger/40 bg-danger/8'
						: 'bg-card'}"
			aria-label="Remote access"
			data-testid="remotes-status"
			data-tone={tone}
		>
			<span
				class="size-2.5 shrink-0 rounded-full {tone === 'ok'
					? 'bg-success'
					: tone === 'need'
						? 'bg-gold'
						: tone === 'trouble'
							? 'bg-danger'
							: 'bg-muted-foreground'}"
				aria-hidden="true"
			></span>
			<span class="min-w-0 flex-1">
				<span class="block text-lg">{headline}</span>
				{#if on && view.state === 'online' && view.since}<span
						class="block text-xs text-muted-foreground">since {ago(view.since, now)}</span
					>{/if}
			</span>
			{#if running}
				<Button
					variant="outline"
					size="sm"
					disabled={busy !== null}
					onclick={() => act('stop')}
					data-testid="remotes-toggle">{busy === 'stop' ? 'Stopping…' : 'Stop'}</Button
				>
			{:else}
				<Button
					size="sm"
					disabled={busy !== null}
					onclick={() => act('start')}
					data-testid="remotes-toggle">{busy === 'start' ? 'Starting…' : 'Start'}</Button
				>
			{/if}
		</section>
		{#if error}<p class="mt-2 text-sm text-danger" role="alert">{error}</p>{/if}

		<div class="mt-4">
			<PanelMap
				label="How a browser reaches this ship"
				off={!(on && view.state === 'online')}
				chain={[
					{ label: 'Browser', sub: 'You', icon: AppWindow },
					{ label: gatewayHost, sub: 'Gateway', icon: ShipWheel },
					{
						label: 'This ship',
						sub: view.device?.name ?? 'Not paired yet',
						icon: Laptop,
						faint: !view.device
					}
				]}
				testid="remotes-map"
			/>
		</div>

		{#if pending}
			<section
				class="mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-gold/60 bg-gold/8 px-4 py-3"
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

		<div class="mt-4 grid gap-4 sm:grid-cols-2">
			<div class="flex gap-3 rounded-lg border bg-card px-4 py-4" data-testid="remotes-passkeys">
				<KeyRound class="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
				<div class="min-w-0">
					<p class="font-medium">Trusted passkeys</p>
					<p class="mt-0.5 text-sm text-muted-foreground">
						{#if !view.device}Set when this machine is paired.
						{:else if view.device.passkeys === null}Not checked: any session the gateway opens is
							served.
						{:else if view.device.passkeys.length === 0}Could not be read: every session is refused.
						{:else}{view.device.passkeys.length}
							{view.device.passkeys.length === 1 ? 'passkey signs' : 'passkeys sign'} every session.{/if}
					</p>
					<button class="mt-2 text-sm font-medium text-gold hover:underline" onclick={manage}
						>Manage →</button
					>
				</div>
			</div>
			<div class="flex gap-3 rounded-lg border bg-card px-4 py-4" data-testid="remotes-device">
				<Laptop class="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
				<div class="min-w-0">
					<p class="font-medium">{view.device ? 'Approved device' : 'Not paired'}</p>
					<p class="mt-0.5 text-sm break-words text-muted-foreground">
						{#if view.device}{view.device.name} · paired {new Date(
								view.device.pairedAt
							).toLocaleDateString()}{:else}Start pairs it with {gatewayHost}.{/if}
					</p>
					<button class="mt-2 text-sm font-medium text-gold hover:underline" onclick={manage}
						>Manage →</button
					>
				</div>
			</div>
		</div>
	</div>

	<div class="min-w-0">
		<div class="flex items-baseline justify-between gap-3">
			<h2 class="section-label flex-1">Recent sessions</h2>
			{#if sessions.length}<span class="text-xs text-muted-foreground"
					>{Math.min(SHOWN, sessions.length)} of {sessions.length}</span
				>{/if}
		</div>
		{#if sessions.length}
			<div class="mt-3 overflow-x-auto rounded-lg border bg-card">
				<table class="w-full text-sm" data-testid="remotes-sessions">
					<thead>
						<tr class="border-b border-hair text-left">
							<th class="mono-label px-4 py-2.5 font-medium">User</th>
							<th class="mono-label px-4 py-2.5 font-medium">Last active</th>
							<th class="mono-label px-4 py-2.5 text-right font-medium">Requests</th>
						</tr>
					</thead>
					<tbody class="divide-y divide-hair">
						{#each sessions.slice(0, SHOWN) as s (s.id)}
							<tr>
								<td class="px-4 py-2.5">{s.user}</td>
								<td class="px-4 py-2.5 text-muted-foreground">{ago(s.lastAt, now)}</td>
								<td class="px-4 py-2.5 text-right tabular-nums">{s.requests.toLocaleString()}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			{#if sessions.length > SHOWN}<button
					class="mt-2 text-sm font-medium text-gold hover:underline"
					onclick={manage}>View all {sessions.length} sessions →</button
				>{/if}
		{:else}
			<p class="mt-3 rounded-lg border bg-card px-4 py-3 text-sm text-muted-foreground">
				No one has opened this machine through the gateway yet.
			</p>
		{/if}

		<PanelDetails
			summary="Controls and security details"
			hint={waiting ? 'Needs you' : null}
			icon={LockKeyhole}
			id="remote-controls"
			bind:open={detailsOpen}
			testid="remotes-details"
		>
			{#key revision}
				<div class="-mt-8">
					<RemotesPanel view={current ?? initial} onchange={(v) => (current = v)} />
				</div>
			{/key}
		</PanelDetails>
	</div>
</div>
