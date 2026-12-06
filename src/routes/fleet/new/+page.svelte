<script lang="ts">
	import { Check, LoaderCircle, Mail, UserRound, UsersRound } from '@lucide/svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { fleetsChange } from '$lib/client/fleets';
	import { slugFromName, type FleetMade, type FleetsView } from '$lib/fleets';
	import { Button } from '$lib/components/ui/button';
	import PanelHead from '$lib/components/wh/fleet/panels/PanelHead.svelte';
	import FleetRail from '$lib/components/wh/fleet/journey/FleetRail.svelte';
	import NotConnected from '$lib/components/wh/fleet/journey/NotConnected.svelte';

	/**
	 * Fleet → Create a fleet: a team fleet (a name, its address, and who to invite, mailed
	 * by Fleetyard), or "Just me". This Mac joins it. Only the captain, here in their own
	 * browser, can do this; cloud machines start off until an owner turns them on on
	 * Fleetyard, and everyone after the first invites is invited there.
	 */
	let { data } = $props();
	const fleets = $derived(data.fleets as FleetsView);
	const list = $derived(fleets.list);

	let kind = $state<'team' | 'personal'>(
		page.url.searchParams.get('kind') === 'personal' ? 'personal' : 'team'
	);
	let name = $state('');
	let slug = $state('');
	let slugTouched = $state(false);
	let invites = $state('');
	let busy = $state(false);
	let error = $state('');
	let field = $state<'name' | 'slug' | 'invites' | null>(null);
	let made = $state<FleetMade | null>(null);

	const address = $derived(slugTouched ? slug : slugFromName(name));
	const emails = $derived(
		invites
			.split(/[\s,;]+/)
			.map((e) => e.trim())
			.filter(Boolean)
	);
	const host = $derived(
		list?.console ? (URL.parse(list.console)?.host ?? 'fleetyard') : 'fleetyard'
	);
	const canTeam = $derived(!!list?.canCreate.team);
	const canPersonal = $derived(!!list?.canCreate.personal);

	async function submit(e: SubmitEvent) {
		e.preventDefault();
		error = '';
		field = null;
		if (kind === 'team' && !name.trim()) {
			error = 'Give the fleet a name.';
			field = 'name';
			return;
		}
		busy = true;
		const body =
			kind === 'personal'
				? { kind: 'personal' }
				: { kind: 'team', name: name.trim(), slug: address || undefined, invites: emails };
		const r = await fleetsChange<FleetMade>(page.data.sessionToken as string, '/v1/fleets', body);
		busy = false;
		if (!r.ok) {
			error = r.message;
			field =
				r.code === 'taken' || /address/i.test(r.message)
					? 'slug'
					: /email|invite/i.test(r.message)
						? 'invites'
						: null;
			return;
		}
		made = r.value;
	}
</script>

<svelte:head><title>Create a fleet · Fleet · Wheelhouse</title></svelte:head>

{#if !list}
	<NotConnected {fleets} title="Create a fleet" />
{:else if made}
	<PanelHead
		kicker="Fleet · made"
		title={made.fleet.kind === 'personal' ? 'Your own' : made.fleet.name}
		gold="fleet"
		sub="You’re its owner, and this Mac is in it."
		testid="fleet-title"
	/>
	<FleetRail step={3} />
	<section class="mt-6 max-w-2xl rounded-lg border bg-card px-5 py-5" data-testid="fleet-made">
		<p class="flex items-center gap-2 font-medium">
			<Check class="size-4 text-success" aria-hidden="true" />Made {made.fleet.name}
		</p>
		{#if made.invited.length}
			<h2 class="section-label mt-4">Invited</h2>
			<ul class="mt-2 grid gap-1.5 text-sm">
				{#each made.invited as i (i.address)}
					<li class="flex items-center gap-2">
						<Mail class="size-3.5 text-muted-foreground" aria-hidden="true" />{i.address}
						<span class="text-xs text-muted-foreground"
							>{i.mailed ? '· mailed' : '· not mailed: it waits on Fleetyard’s People'}</span
						>
					</li>
				{/each}
			</ul>
		{/if}
		<p class="mt-4 text-sm text-muted-foreground">
			Bring the rest of your crew on Fleetyard: invites, roles and who may start cloud machines are
			kept there.
		</p>
		<div class="mt-4 flex flex-wrap gap-2">
			<Button onclick={() => goto('/fleet', { invalidateAll: true })} data-testid="fleet-made-open"
				>Open the fleet</Button
			>
			{#if made.manage}<a
					class="inline-flex items-center rounded-md border px-3 py-1.5 text-sm hover:bg-muted/60"
					href={made.manage}
					target="_blank"
					rel="noreferrer noopener">Invite on Fleetyard ↗</a
				>{/if}
		</div>
	</section>
{:else}
	<PanelHead
		kicker="Fleet · step 2"
		title="Create a"
		gold="fleet"
		sub="You’ll be its owner, and this Mac joins it."
		testid="fleet-title"
	/>
	<FleetRail step={2} />

	<form class="mt-6 grid max-w-2xl gap-5" onsubmit={submit} data-testid="fleet-create-form">
		<fieldset class="grid gap-2">
			<legend class="section-label">Who it’s for</legend>
			<div class="mt-2 grid gap-3 sm:grid-cols-2">
				<label
					class={[
						'flex cursor-pointer items-start gap-3 rounded-lg border bg-card px-4 py-3',
						kind === 'team' && 'border-gold/60 bg-gold/8',
						!canTeam && 'cursor-not-allowed opacity-60'
					]}
				>
					<input
						type="radio"
						name="kind"
						value="team"
						class="mt-1 accent-[var(--color-gold)]"
						bind:group={kind}
						disabled={!canTeam}
					/>
					<span>
						<span class="flex items-center gap-2 font-medium"
							><UsersRound class="size-4 text-muted-foreground" aria-hidden="true" />A team</span
						>
						<span class="block text-sm text-muted-foreground"
							>{canTeam
								? 'People, their Firstmates and one knowledge base.'
								: 'Making team fleets is off for your account.'}</span
						>
					</span>
				</label>
				<label
					class={[
						'flex cursor-pointer items-start gap-3 rounded-lg border bg-card px-4 py-3',
						kind === 'personal' && 'border-gold/60 bg-gold/8',
						!canPersonal && 'cursor-not-allowed opacity-60'
					]}
				>
					<input
						type="radio"
						name="kind"
						value="personal"
						class="mt-1 accent-[var(--color-gold)]"
						bind:group={kind}
						disabled={!canPersonal}
					/>
					<span>
						<span class="flex items-center gap-2 font-medium"
							><UserRound class="size-4 text-muted-foreground" aria-hidden="true" />Just me</span
						>
						<span class="block text-sm text-muted-foreground"
							>{canPersonal
								? 'Every machine of yours, nobody else.'
								: 'You have a fleet of your own already.'}</span
						>
					</span>
				</label>
			</div>
		</fieldset>

		{#if kind === 'team'}
			<label class="grid gap-1.5">
				<span class="text-sm font-medium">Name</span>
				<input
					class="h-9 rounded-md border bg-card px-3 text-sm"
					bind:value={name}
					maxlength="60"
					placeholder="Larkspur Market"
					autocomplete="organization"
					aria-invalid={field === 'name' ? 'true' : undefined}
					data-testid="fleet-create-name"
				/>
			</label>
			<label class="grid gap-1.5">
				<span class="text-sm font-medium">Address</span>
				<span
					class="flex h-9 items-center overflow-hidden rounded-md border bg-card text-sm"
					aria-invalid={field === 'slug' ? 'true' : undefined}
				>
					<span class="border-r border-hair bg-muted/40 px-3 py-2 text-muted-foreground"
						>{host}/fleets/</span
					>
					<input
						class="h-full min-w-0 flex-1 bg-transparent px-3"
						value={address}
						oninput={(e) => {
							slugTouched = true;
							slug = (e.currentTarget as HTMLInputElement).value.toLowerCase();
						}}
						maxlength="40"
						placeholder="larkspur"
						data-testid="fleet-create-slug"
					/>
				</span>
			</label>
			<label class="grid gap-1.5">
				<span class="text-sm font-medium"
					>Invite by email <span class="font-normal text-muted-foreground">(optional)</span></span
				>
				<textarea
					class="min-h-20 rounded-md border bg-card px-3 py-2 text-sm"
					bind:value={invites}
					placeholder="sam@example.com, priya@example.com"
					aria-invalid={field === 'invites' ? 'true' : undefined}
					data-testid="fleet-create-invites"></textarea>
				<span class="text-xs text-muted-foreground"
					>Up to 20, as members. Fleetyard mails each one; invite more, and change roles, there.</span
				>
			</label>
		{/if}

		<ul class="grid gap-1.5 rounded-lg border bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
			<li>Cloud machines start off, until an owner turns them on on Fleetyard.</li>
			<li>Only you, here in your own browser, can do this: Firstmate and its crews can’t.</li>
		</ul>

		{#if error}<p class="text-sm text-danger" role="alert" data-testid="fleet-create-error">
				{error}
			</p>{/if}
		<div class="flex flex-wrap gap-2">
			<Button
				type="submit"
				disabled={busy || (kind === 'team' ? !canTeam : !canPersonal)}
				data-testid="fleet-create-submit"
			>
				{#if busy}<LoaderCircle class="animate-spin" />Making it…{:else if kind === 'personal'}Choose
					Just me{:else}Create the fleet{/if}
			</Button>
			<a class="inline-flex items-center px-3 text-sm underline" href="/fleet/start">Back</a>
		</div>
	</form>
{/if}
