<script lang="ts">
	import { Anchor, Link2, Mail, UserRound, UsersRound } from '@lucide/svelte';
	import { roleWord, type FleetsList } from '$lib/fleets';
	import PanelHead from '../panels/PanelHead.svelte';
	import FleetRail from './FleetRail.svelte';

	/**
	 * Step 2: this Mac is connected; the captain makes a fleet or joins one. Invites
	 * waiting for them by name come first, one click from joining; then a team fleet,
	 * "Just me" while they have no fleet of their own, and an invite link pasted.
	 */
	let { list, first }: { list: FleetsList; first: boolean } = $props();

	const shipName = $derived(list.ship.name || 'this Mac');
	const date = (iso: string | null) => {
		const at = iso ? Date.parse(iso) : NaN;
		return Number.isNaN(at)
			? null
			: new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
	};
</script>

<PanelHead
	kicker={first ? 'Fleet · none yet' : 'Fleet · another fleet'}
	title="Create or"
	gold="join"
	sub="This Mac is connected as {shipName}. Make a fleet for your team, or join one you’re invited to."
	testid="fleet-title"
/>

<FleetRail step={2} />

{#if list.waiting.length}
	<section class="mt-6" aria-labelledby="fleet-waiting-title" data-testid="fleet-waiting">
		<h2 id="fleet-waiting-title" class="section-label">Waiting for you</h2>
		<ul class="mt-3 grid gap-3 sm:grid-cols-2">
			{#each list.waiting as w (w.id)}
				<li class="flex flex-col rounded-lg border border-gold/60 bg-gold/8 px-4 py-4">
					<span class="flex items-center gap-2 text-sm text-muted-foreground"
						><Mail class="size-4" aria-hidden="true" />{w.inviter
							? `${w.inviter} invited you`
							: 'You’re invited'}</span
					>
					<span class="mt-1 font-display text-xl">{w.fleet.name}</span>
					<span class="mt-1 text-sm text-muted-foreground"
						>As {roleWord(w.role).toLowerCase()}{#if date(w.expiresAt)}
							· until {date(w.expiresAt)}{/if}</span
					>
					<a
						class="mt-3 inline-flex w-fit items-center gap-2 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90"
						href="/fleet/join?inviteId={encodeURIComponent(w.id)}"
						data-testid="fleet-waiting-join"
						><Anchor class="size-4" aria-hidden="true" />Look and join</a
					>
				</li>
			{/each}
		</ul>
	</section>
{/if}

<section class="mt-6" aria-labelledby="fleet-choose-title">
	<h2 id="fleet-choose-title" class="section-label">
		{list.waiting.length ? 'Or' : 'Choose one'}
	</h2>
	<div class="mt-3 grid gap-4 md:grid-cols-3">
		{#if list.canCreate.team}
			<a
				class="block rounded-lg border bg-card px-4 py-4 hover:bg-muted/40"
				href="/fleet/new"
				data-testid="fleet-choose-team"
			>
				<span class="flex items-center gap-2.5 font-medium"
					><UsersRound class="size-4 text-muted-foreground" aria-hidden="true" />Create a team fleet</span
				>
				<span class="mt-2 block text-sm text-muted-foreground"
					>A name, an address and who to invite. You’re its owner; it has its own knowledge base.</span
				>
			</a>
		{:else}
			<div
				class="rounded-lg border border-dashed bg-card px-4 py-4"
				data-testid="fleet-choose-team"
				data-locked="true"
			>
				<span class="flex items-center gap-2.5 font-medium text-muted-foreground"
					><UsersRound class="size-4" aria-hidden="true" />Create a team fleet</span
				>
				<span class="mt-2 block text-sm text-muted-foreground"
					>Making team fleets is off for your account on this gateway. Join one instead.</span
				>
			</div>
		{/if}
		{#if list.canCreate.personal}
			<a
				class="block rounded-lg border bg-card px-4 py-4 hover:bg-muted/40"
				href="/fleet/new?kind=personal"
				data-testid="fleet-choose-personal"
			>
				<span class="flex items-center gap-2.5 font-medium"
					><UserRound class="size-4 text-muted-foreground" aria-hidden="true" />Just me</span
				>
				<span class="mt-2 block text-sm text-muted-foreground"
					>A fleet of your own: every machine of yours in it, nobody else.</span
				>
			</a>
		{/if}
		<a
			class="block rounded-lg border bg-card px-4 py-4 hover:bg-muted/40"
			href="/fleet/join"
			data-testid="fleet-choose-join"
		>
			<span class="flex items-center gap-2.5 font-medium"
				><Link2 class="size-4 text-muted-foreground" aria-hidden="true" />Join with an invite link</span
			>
			<span class="mt-2 block text-sm text-muted-foreground"
				>Paste the link someone sent you. You see the fleet before you join.</span
			>
		</a>
	</div>
	<p class="mt-4 max-w-prose text-xs text-muted-foreground">
		Only you, here in your own browser, can make or join a fleet: Firstmate and its crews can’t.
		{#if list.console}People, roles and team settings are kept on <a
				class="underline"
				href={list.console}
				target="_blank"
				rel="noreferrer noopener">Fleetyard ↗</a
			>.{/if}
	</p>
</section>
