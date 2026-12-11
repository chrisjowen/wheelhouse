<script lang="ts">
	import type { CloudView } from '$lib/cloud';
	import { ago } from '$lib/format';
	import { Button } from '$lib/components/ui/button';

	/**
	 * Fleet → Remotes' security details, in rows: the gateway, this machine and its key, the
	 * passkeys it trusts (and any change of them the gateway asked for, to approve or reject
	 * here), when the gateway was last heard from, what is kept of sessions, and revoking the
	 * machine. Actions go through the page's `act`, which keeps the view.
	 */
	let {
		view,
		now,
		busy,
		act
	}: {
		view: CloudView;
		now: number;
		busy: string | null;
		act: (action: string, extra?: Record<string, unknown>) => Promise<unknown>;
	} = $props();

	let confirming = $state(false);

	async function revoke() {
		await act('disconnect');
		confirming = false;
	}
</script>

<div class="@container">
	<dl
		class="grid gap-x-4 gap-y-1 text-[0.8rem] @lg:grid-cols-[9.5rem_minmax(0,1fr)] @lg:gap-y-3 [&_dd]:m-0 [&_dd]:min-w-0 [&_dd]:not-last:mb-3 @lg:[&_dd]:not-last:mb-0 [&_dt]:text-muted-foreground"
	>
		<dt>Gateway</dt>
		<dd>
			<p class="font-mono text-xs break-all text-foreground/80" data-testid="gateway">
				{view.gateway}
			</p>
			<p class="mt-1 text-xs text-muted-foreground" data-testid="gateway-from-overview">
				{view.device ? 'This machine is paired there. ' : ''}Change it in
				<a class="underline" href="/fleet">Fleet → Membership</a>.
			</p>
		</dd>

		<dt>This machine</dt>
		<dd>
			{#if view.device}
				<p>
					<span class="font-medium">{view.device.name}</span>
					<span class="text-muted-foreground"
						>{view.device.user ? ` · approved by ${view.device.user}` : ''} · paired {new Date(
							view.device.pairedAt
						).toLocaleDateString()}</span
					>
				</p>
			{:else}
				<p class="text-muted-foreground">
					Not connected yet: connect it in <a class="underline" href="/fleet">Fleet → Membership</a
					>.
				</p>
			{/if}
		</dd>

		{#if view.device}
			<dt>Key fingerprint</dt>
			<dd>
				<code class="font-mono text-xs text-foreground/80" data-testid="fingerprint"
					>{view.device.fingerprint}</code
				>
				<p class="mt-1 text-xs text-muted-foreground">
					Kept in <span class="break-all">{view.keyStore}</span>, readable by your user only. It
					never leaves this machine.
				</p>
			</dd>

			<dt>Trusted passkeys</dt>
			<dd data-testid="trusted-passkeys">
				{#if view.device.passkeys === null}
					<p class="text-warning">Not checked on this machine.</p>
					<p class="mt-0.5 text-xs text-muted-foreground">
						It was paired without your passkeys, so it serves any session the gateway opens. Revoke
						it and connect it again in Membership: it then trusts your passkeys and checks every
						session’s signature itself.
					</p>
				{:else if view.device.passkeys.length === 0}
					<p class="text-danger">
						The passkeys this machine trusts could not be read, so it refuses every session. Revoke
						it and connect it again in Membership.
					</p>
				{:else}
					<ul class="space-y-1">
						{#each view.device.passkeys as p, i (i)}
							<li>
								<span class="font-medium">{p.name || 'Unnamed passkey'}</span>
								<code class="ml-1 font-mono text-xs text-muted-foreground" data-testid="passkey"
									>{p.fingerprint}</code
								>
							</li>
						{/each}
					</ul>
					<p class="mt-1 text-xs text-muted-foreground">
						This machine checks every session itself and serves only sessions one of these passkeys
						signed, so the gateway cannot open one on its own. After you add or remove a passkey on
						your gateway, ask for the change with Update trusted passkeys on My machines, signed
						with one this machine trusts, then approve it here.{view.device.pinnedAt
							? ` Last changed ${new Date(view.device.pinnedAt).toLocaleDateString()}.`
							: ''}
					</p>
					{#if view.device.pending}
						{@const change = view.device.pending}
						<div
							class="mt-3 rounded-lg border border-gold/55 bg-gold/8 px-3 py-3"
							data-testid="pending-pins"
						>
							<p class="font-medium">The gateway asks this machine to trust other passkeys</p>
							<p class="mt-0.5 text-xs text-muted-foreground">
								Asked {ago(change.requestedAt, now)}{change.signedBy
									? `, signed with ${change.signedBy}`
									: ''}. Nothing changes until you decide here; without a decision it lapses at {new Date(
									change.expiresAt
								).toLocaleTimeString()}.
							</p>
							<p class="mt-2 text-xs font-medium text-muted-foreground">It would trust</p>
							<ul class="mt-0.5 space-y-1">
								{#each change.passkeys as k, i (i)}
									<li>
										<span class="font-medium">{k.name || 'Unnamed passkey'}</span>
										<code
											class="ml-1 font-mono text-xs text-muted-foreground"
											data-testid="proposed">{k.fingerprint}</code
										>
										{#if k.added}<span class="ml-1 text-xs font-medium text-gold">new</span>{/if}
									</li>
								{/each}
							</ul>
							{#if change.removed.length}
								<p class="mt-2 text-xs font-medium text-muted-foreground">and stop trusting</p>
								<ul class="mt-0.5 space-y-1 text-muted-foreground">
									{#each change.removed as k, i (i)}
										<li>
											<span>{k.name || 'Unnamed passkey'}</span>
											<code class="ml-1 font-mono text-xs" data-testid="removed"
												>{k.fingerprint}</code
											>
										</li>
									{/each}
								</ul>
							{/if}
							<p class="mt-2 text-xs text-muted-foreground">
								Approve only a change you started yourself, after checking each new passkey’s
								fingerprint against the passkey or authenticator itself, or a device you trust: not
								against your gateway’s Account page, which the gateway serves. Until then, only the
								passkeys above can open this machine.
							</p>
							<div class="mt-2 flex flex-wrap gap-2">
								<Button
									size="sm"
									disabled={busy !== null}
									onclick={() => act('approve-pins', { id: change.id })}
									data-testid="approve-pins">Approve</Button
								>
								<Button
									variant="outline"
									size="sm"
									disabled={busy !== null}
									onclick={() => act('reject-pins', { id: change.id })}
									data-testid="reject-pins">Reject</Button
								>
							</div>
						</div>
					{/if}
				{/if}
			</dd>

			<dt>Last seen</dt>
			<dd class="text-muted-foreground">
				<p data-testid="last-seen">
					{view.lastSeen
						? `The gateway was last heard from ${ago(view.lastSeen, now)}.`
						: 'Not connected yet.'}
				</p>
				{#if view.state === 'not-running'}
					<p class="mt-0.5 text-xs">
						Wheelhouse keeps the connection up while <code>wheelhouse open</code> runs; otherwise
						run
						<code>wheelhouse remote run</code>.
					</p>
				{:else if view.state === 'off'}
					<p class="mt-0.5 text-xs">
						Paused: nothing reaches this machine until you press Resume. Once resumed, it stays on,
						across restarts too, until you pause it.
					</p>
				{/if}
			</dd>

			<dt>Sessions</dt>
			<dd class="text-muted-foreground">
				Who opened this machine through the gateway, how many requests and when; never what was
				sent. Pause disconnects them all.
			</dd>

			<dt>Revoke</dt>
			<dd>
				{#if confirming}
					<p>
						Revoking removes this machine on the gateway and deletes its key here. To use it
						remotely again, connect it in Membership.
					</p>
					<div class="mt-2 flex flex-wrap gap-2">
						<Button
							variant="destructive"
							size="sm"
							disabled={busy !== null}
							onclick={revoke}
							data-testid="confirm-disconnect">Revoke this machine</Button
						>
						<Button
							variant="ghost"
							size="sm"
							disabled={busy !== null}
							onclick={() => (confirming = false)}>Keep it</Button
						>
					</div>
				{:else}
					<Button
						variant="outline"
						size="sm"
						disabled={busy !== null}
						onclick={() => (confirming = true)}>Revoke…</Button
					>
				{/if}
			</dd>
		{/if}
	</dl>
</div>
