<script lang="ts">
	import { inviteAddress, type CrewMember, type Handoff } from '$lib/fleetmembers';
	import { Button } from '$lib/components/ui/button';

	/**
	 * Invite to the fleet: one field for an email or @github, Member or Manager, and Send.
	 * Send checks the address, then opens Fleetyard's invite page, which sends it once the
	 * captain confirms with their passkey and brings them back to Members. Only an owner
	 * invites a Manager.
	 */
	let {
		fleetName,
		crew,
		waiting,
		managers,
		onclose,
		onsend
	}: {
		fleetName: string;
		crew: CrewMember[];
		waiting: { address: string | null }[];
		/** The captain may invite Managers too (an owner). */
		managers: boolean;
		onclose: () => void;
		/** Opens Fleetyard's hand-off page for the invite. */
		onsend: (change: Handoff) => void;
	} = $props();

	let to = $state('');
	let role = $state<'member' | 'manager'>('member');
	let why = $state('');

	const HINT = {
		member: 'Member: their ship joins the fleet and shares how it is doing.',
		manager: 'Manager: also invites and removes members and changes roles.'
	};

	function send(e: SubmitEvent) {
		e.preventDefault();
		const got = inviteAddress(to, crew, waiting);
		if (!got.ok) {
			why = got.why;
			return;
		}
		why = '';
		onsend({ action: 'invite', address: got.address, role: managers ? role : 'member' });
	}
</script>

<section class="mt-5 rounded-xl border border-gold/40 bg-card px-5 py-4" data-testid="invite-panel">
	<div class="flex items-center justify-between gap-3">
		<b class="font-title text-xl font-normal">Invite to {fleetName}</b>
		<Button variant="outline" size="sm" onclick={onclose}>Close</Button>
	</div>
	<form class="mt-3 flex flex-wrap items-center gap-2.5" onsubmit={send} novalidate>
		<input
			class="h-9 min-w-56 flex-1 rounded-md border bg-background px-3 text-sm"
			placeholder="Email or @github"
			aria-label="Email address or GitHub login"
			autocomplete="off"
			bind:value={to}
			aria-invalid={why ? 'true' : undefined}
			data-testid="invite-to"
		/>
		{#if managers}
			<span class="inline-flex rounded-md border p-0.5" role="radiogroup" aria-label="Role">
				{#each ['member', 'manager'] as const as r (r)}
					<button
						type="button"
						role="radio"
						aria-checked={role === r}
						class="rounded px-3 py-1 text-sm {role === r
							? 'bg-gold/15 text-foreground'
							: 'text-muted-foreground hover:text-foreground'}"
						onclick={() => (role = r)}>{r === 'member' ? 'Member' : 'Manager'}</button
					>
				{/each}
			</span>
		{/if}
		<Button type="submit" data-testid="invite-send">Send on Fleetyard</Button>
	</form>
	{#if why}<p class="mt-2 text-sm text-danger" role="alert">{why}</p>{/if}
	<p class="mt-2 text-[0.8rem] text-muted-foreground">{HINT[role]}</p>
	<p class="mt-1 text-[0.8rem] text-muted-foreground">
		An email address gets a link by mail; a GitHub login sees the invite when they sign in to
		Fleetyard. Invites last 7 days. Send opens Fleetyard to confirm it with your passkey, then
		brings you back here.
	</p>
</section>
