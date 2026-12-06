<script lang="ts">
	import { Anchor, Eye, LoaderCircle, Mail, TerminalSquare, UsersRound } from '@lucide/svelte';
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { fleetsChange } from '$lib/client/fleets';
	import { roleWord, type FleetInviteLookup, type FleetJoined, type FleetsView } from '$lib/fleets';
	import { Button } from '$lib/components/ui/button';
	import PanelHead from '$lib/components/wh/fleet/panels/PanelHead.svelte';
	import FleetRail from '$lib/components/wh/fleet/journey/FleetRail.svelte';
	import NotConnected from '$lib/components/wh/fleet/journey/NotConnected.svelte';

	/**
	 * Fleet → Join with an invite: a pasted link (or one waiting for the captain by name,
	 * `?inviteId=`) looked up without using it, so they see the fleet, who invited them and
	 * their role first; then Join, which connects this Mac to it too.
	 */
	let { data } = $props();
	const fleets = $derived(data.fleets as FleetsView);

	const inviteId = page.url.searchParams.get('inviteId');
	let link = $state(page.url.searchParams.get('invite') ?? '');
	let invite = $state<FleetInviteLookup | null>(null);
	let busy = $state<'look' | 'join' | null>(null);
	let error = $state('');

	const body = () => (inviteId && !link ? { inviteId } : { invite: link.trim() });

	async function look(e?: SubmitEvent) {
		e?.preventDefault();
		if (!inviteId && !link.trim()) {
			error = 'Paste the invite link first.';
			return;
		}
		busy = 'look';
		error = '';
		invite = null;
		const r = await fleetsChange<{ invite: FleetInviteLookup }>(
			page.data.sessionToken as string,
			'/v1/fleets/invite',
			body()
		);
		busy = null;
		if (!r.ok) error = r.message;
		else invite = r.value.invite;
	}

	async function join() {
		busy = 'join';
		error = '';
		const r = await fleetsChange<FleetJoined>(
			page.data.sessionToken as string,
			'/v1/fleets/join',
			body()
		);
		busy = null;
		if (!r.ok) {
			error = r.message;
			return;
		}
		await goto('/fleet', { invalidateAll: true });
	}

	onMount(() => {
		if (fleets.list && (inviteId || link)) void look();
	});

	const date = (iso: string | null) => {
		const at = iso ? Date.parse(iso) : NaN;
		return Number.isNaN(at)
			? null
			: new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'long' });
	};
</script>

<svelte:head><title>Join a fleet · Fleet · Wheelhouse</title></svelte:head>

{#if !fleets.list}
	<NotConnected {fleets} title="Join a fleet" />
{:else}
	<PanelHead
		kicker="Fleet · step 2"
		title="Join with an"
		gold="invite"
		sub="See the fleet before you join it. This Mac joins with you."
		testid="fleet-title"
	/>
	<FleetRail step={2} />

	{#if !inviteId}
		<form class="mt-6 flex max-w-2xl flex-wrap gap-2" onsubmit={look} data-testid="fleet-join-form">
			<label class="sr-only" for="fleet-invite-link">Invite link</label>
			<input
				id="fleet-invite-link"
				class="h-9 min-w-0 flex-1 rounded-md border bg-card px-3 text-sm"
				bind:value={link}
				placeholder="https://fleetyard.io/teams/join/…"
				autocomplete="off"
				spellcheck="false"
				data-testid="fleet-join-link"
			/>
			<Button
				type="submit"
				variant="outline"
				disabled={busy !== null}
				data-testid="fleet-join-look"
			>
				{#if busy === 'look'}<LoaderCircle class="animate-spin" />Looking…{:else}Look it up{/if}
			</Button>
		</form>
	{:else if busy === 'look'}
		<p class="mt-6 flex items-center gap-2 text-sm text-muted-foreground">
			<LoaderCircle class="size-4 animate-spin" aria-hidden="true" />Looking up the invite…
		</p>
	{/if}

	{#if error}<p
			class="mt-4 max-w-2xl text-sm text-danger"
			role="alert"
			data-testid="fleet-join-error"
		>
			{error}
		</p>{/if}

	{#if invite}
		<section
			class="mt-6 max-w-2xl rounded-lg border border-gold/60 bg-gold/8 px-5 py-5"
			aria-labelledby="fleet-invite-title"
			data-testid="fleet-invite"
		>
			<p class="flex items-center gap-2 text-sm text-muted-foreground">
				<Mail class="size-4" aria-hidden="true" />{invite.inviter
					? `${invite.inviter} invited you`
					: 'You’re invited'}
			</p>
			<h2 id="fleet-invite-title" class="mt-1 font-display text-2xl">{invite.fleet.name}</h2>
			<p class="mt-1 text-sm text-muted-foreground">
				As {roleWord(invite.role).toLowerCase()}{#if date(invite.expiresAt)}
					· the invite lasts until {date(invite.expiresAt)}{/if}
			</p>
			{#if invite.already}
				<p class="mt-3 text-sm">
					You’re in this fleet already: joining uses nothing, and puts this Mac in it.
				</p>
			{/if}
			<ul class="mt-4 grid gap-2.5 text-sm">
				<li class="flex items-start gap-2.5">
					<UsersRound class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
					<span>You’ll see its people, and whether their Firstmates are on and working.</span>
				</li>
				<li class="flex items-start gap-2.5">
					<Eye class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
					<span>Crews on this Mac search the team’s knowledge, and file what they learn.</span>
				</li>
				<li class="flex items-start gap-2.5">
					<TerminalSquare class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
					<span
						>Your terminals stay yours: nobody in the fleet opens this Mac. Remote access stays with
						you alone.</span
					>
				</li>
			</ul>
			<div class="mt-5 flex flex-wrap gap-2">
				<Button disabled={busy !== null} onclick={join} data-testid="fleet-join-submit">
					{#if busy === 'join'}<LoaderCircle class="animate-spin" />Joining…{:else}<Anchor
							class="size-4"
							aria-hidden="true"
						/>Join {invite.fleet.name}{/if}
				</Button>
				<a class="inline-flex items-center px-3 text-sm underline" href="/fleet/start">Not now</a>
			</div>
		</section>
	{/if}
{/if}
