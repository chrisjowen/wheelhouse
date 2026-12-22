<script lang="ts">
	import { Check, Copy, Lock, X } from '@lucide/svelte';
	import { untrack, type Snippet } from 'svelte';
	import { afterNavigate, invalidate, replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { poll } from '$lib/console';
	import { ago } from '$lib/format';
	import {
		crewChanges,
		crewGlance,
		crewHistory,
		crewOf,
		handoffInvite,
		handoffLink,
		handoffResult,
		handoffReturn,
		heardLine,
		inviteProgress,
		landedToday,
		lastSeen,
		managesPeople,
		moving,
		memberRole,
		type CrewMember,
		type Handoff,
		type InviteSent,
		type ShipEvent
	} from '$lib/fleetmembers';
	import type { FleetEntry, FleetMachines, FleetPeople, FleetsResult } from '$lib/fleets';
	import type { HeardShipEvent, ShipsHeard } from '$lib/shipevents';
	import { Button } from '$lib/components/ui/button';
	import InvitePanel from './InvitePanel.svelte';
	import MemberDrawer from './MemberDrawer.svelte';
	import MemberFace from './MemberFace.svelte';
	import ShipFeed from './ShipFeed.svelte';

	/**
	 * Fleet's crew: the fleet's name (with a chip for each of the captain's team fleets, to show
	 * another), then everyone in the fleet as a crew roster, one tile each with whether their
	 * ship is online, how it is doing, how many tasks it reports moving and, where its captain
	 * shares their work, the task it moved last; a tile opens the member's drawer (their
	 * current tasks with each one's step and PR, their ships, and the latest from them). Beside
	 * it, Fleet's side rail, whose Ship events tab is "From their ships": what members' ships sent (tasks dispatched, steps, PRs,
	 * screenshots, documents, previews; asked for every 15 seconds), who joined and when, and
	 * what changes as the page asks Fleetyard again (twice a minute), until paused. The fleet's
	 * owners and managers see the invites waiting, and invite, cancel invites, change roles and
	 * remove people through Fleetyard's hand-off pages: Fleetyard makes the change once the
	 * captain confirms it with their passkey, then sends them back here, where the page asks
	 * again and says what was done. Back from an invite, it also gives the welcome link to send
	 * the teammate and follows the invite: Invited, Joined, First mate connected.
	 */
	let {
		fleet,
		teams = [],
		people,
		machines,
		gateway,
		fleetyard,
		now,
		rail,
		live = $bindable(true),
		open = $bindable(null),
		flash = $bindable(new Set<string>()),
		hover = $bindable(null)
	}: {
		fleet: FleetEntry;
		/** The captain's team fleets: with more than one, a chip each switches the crew shown. */
		teams?: FleetEntry[];
		people: FleetsResult<FleetPeople>;
		machines: FleetsResult<FleetMachines> | null;
		/** The gateway's name: Fleetyard, or the captain's own. */
		gateway: string;
		/** The gateway's origin, where Fleetyard's hand-off pages are; null when unknown. */
		fleetyard: string | null;
		now: number;
		/** Fleet's side rail, given the ship events to show on its Ship events tab. */
		rail: Snippet<[Snippet]>;
		/** The live events run (the Fleet chart has the same switch). */
		live?: boolean;
		/** The member whose drawer is open (the Fleet chart opens it too). */
		open?: string | null;
		/** Members whose ships just reported something, lit for a moment here and on the chart. */
		flash?: Set<string>;
		/** The member lit here and on the chart. */
		hover?: string | null;
	} = $props();

	const answer = $derived(people.ok ? people.value : null);
	const crew = $derived(
		answer ? crewOf(answer, machines?.ok ? machines.value : null) : ([] as CrewMember[])
	);
	const glance = $derived(crewGlance(crew));
	const canManage = $derived(managesPeople(answer?.fleet.role ?? fleet.role));
	const owner = $derived((answer?.fleet.role ?? fleet.role) === 'owner');
	// Fleetyard brings the captain back here only on this computer; from anywhere else its
	// page opens in a new tab and they come back themselves.
	const back = $derived(handoffReturn(page.url, fleet.slug));
	const away = $derived(back ? undefined : ('_blank' as const));
	const handoff = $derived(
		fleetyard ? (change: Handoff) => handoffLink(fleetyard, fleet.slug, change, back) : null
	);
	function go(change: Handoff) {
		if (!handoff) return;
		if (away) window.open(handoff(change), away, 'noopener');
		else window.location.assign(handoff(change));
		inviting = false;
	}
	const waiting = $derived(answer?.waiting ?? []);
	const alone = $derived(crew.length === 1);
	const words = $derived(fleet.name.split(/\s+/));

	let inviting = $state(false);
	let note = $state('');
	const member = $derived(open ? (crew.find((m) => m.id === open) ?? null) : null);

	// Back from Fleetyard (`fleetyard=done&action=…` or `fleetyard=cancelled`): say what was done,
	// ask Fleetyard again, and drop the marks so a reload doesn't say it twice (a moment later:
	// on a page's first load the router takes no replaceState until it has started).
	afterNavigate(() => {
		const said = handoffResult(page.url.searchParams);
		if (!said) return;
		note = said;
		const inv = handoffInvite(page.url.searchParams, fleetyard);
		if (inv) sent = { ...inv, slug: fleet.slug, address: undefined };
		void invalidate('fleet:members');
		const url = new URL(page.url);
		for (const k of ['fleetyard', 'action', 'invite', 'welcome']) url.searchParams.delete(k);
		setTimeout(() => replaceState(url, page.state));
	});

	// The invite just sent: the welcome link to send, and how it is getting on. Its address is
	// taken from the waiting invites when first seen there (undefined until the people answer).
	let sent = $state<(InviteSent & { slug: string; address: string | null | undefined }) | null>(
		null
	);
	$effect(() => {
		if (!sent || sent.address !== undefined || !answer) return;
		const invite = sent.invite;
		sent.address = waiting.find((w) => w.id === invite)?.address ?? null;
	});
	const sentHere = $derived(sent && sent.slug === fleet.slug ? sent : null);
	const progress = $derived(
		sentHere && answer && sentHere.address !== undefined
			? inviteProgress(answer, sentHere.invite, sentHere.address)
			: null
	);
	const aboard = $derived(!!progress?.connected);
	// Ask Fleetyard again every 10 seconds until their first mate is connected.
	$effect(() => {
		if (!sentHere || aboard) return;
		return poll({
			load: () => invalidate('fleet:members'),
			intervalMs: 10_000,
			immediate: false,
			onresult: () => {},
			onerror: () => {},
			doc: document
		});
	});
	let copied = $state<'' | 'copied' | 'selected'>('');
	let welcomeField = $state<HTMLInputElement | null>(null);
	async function copyWelcome() {
		if (!sentHere) return;
		try {
			await navigator.clipboard.writeText(sentHere.welcome);
			copied = 'copied';
		} catch {
			// No clipboard here: select the link for the captain to copy themselves.
			welcomeField?.select();
			copied = 'selected';
		}
		setTimeout(() => (copied = ''), 4000);
	}

	// "From their ships": who joined and when, then each change between two answers, newest first.
	let changes = $state<ShipEvent[]>([]);
	let fresh = $state(new Set<string>());
	let before: CrewMember[] | null = null;
	$effect(() => {
		const next = crew;
		untrack(() => {
			if (before && answer) {
				const got = crewChanges(before, next, new Date().toISOString());
				if (got.length) {
					changes = [...got.reverse(), ...changes].slice(0, 40);
					fresh = new Set(got.map((e) => e.id));
					flash = new Set(got.map((e) => e.member.id));
					setTimeout(() => (flash = new Set()), 1600);
				}
			}
			if (answer) before = next;
		});
	});
	// What members' ships sent, from the fleet's comms: the latest at first, then what came since.
	let heard = $state<HeardShipEvent[]>([]);
	let cursor: number | null = null;
	let heardFor = '';
	async function hear() {
		const slug = fleet.slug;
		if (heardFor !== slug) {
			heardFor = slug;
			heard = [];
			cursor = null;
		}
		const q = `fleet=${encodeURIComponent(slug)}${cursor !== null ? `&after=${cursor}` : ''}`;
		const r = await fetch(`/api/fleet/members/ships?${q}`).catch(() => null);
		if (!r?.ok || heardFor !== slug) return;
		const got = (await r.json().catch(() => null)) as ShipsHeard | null;
		if (!got) return;
		const first = cursor === null;
		cursor = got.cursor;
		const known = new Set(heard.map((e) => e.cursor));
		const news = got.events.filter((e) => !known.has(e.cursor));
		if (!news.length) return;
		heard = [...heard, ...news].sort((a, b) => a.cursor - b.cursor).slice(-100);
		if (!first) {
			fresh = new Set(news.map((e) => `heard:${e.cursor}`));
			flash = new Set(news.map((e) => e.member.id));
			setTimeout(() => (flash = new Set()), 1600);
		}
	}
	$effect(() => {
		void fleet.slug;
		if (!live) return;
		untrack(() => void hear());
		return poll({
			load: hear,
			intervalMs: 15_000,
			immediate: false,
			onresult: () => {},
			onerror: () => {},
			doc: document
		});
	});
	const feed = $derived(
		[...changes, ...heard.map(heardLine).reverse(), ...crewHistory(crew)]
			.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
			.slice(0, 30)
	);

	// Ask Fleetyard again twice a minute while the page shows and the events are live.
	$effect(() => {
		if (!live) return;
		return poll({
			load: () => invalidate('fleet:members'),
			intervalMs: 30_000,
			immediate: false,
			onresult: () => {},
			onerror: () => {},
			doc: document
		});
	});

	// The waiting invites' and the members' times move on.
	let tick = $state(Date.now());
	$effect(() => {
		tick = now;
		const t = setInterval(() => (tick = Date.now()), 30_000);
		return () => clearInterval(t);
	});
	const landed = $derived(landedToday(crew, heard, tick));

	const shipLine = (m: CrewMember) => {
		const s = m.ships[0];
		if (!s) return null;
		return { name: s.name, more: m.ships.length - 1, version: s.version };
	};
</script>

<div class="mt-8 mb-3.5 flex flex-wrap items-center gap-3">
	<h2 class="font-title text-[1.75rem] leading-tight" data-testid="members-title">
		{#if words.length > 1}{words.slice(0, -1).join(' ')}
			<em class="text-gold">{words.at(-1)}</em>{:else}<em class="text-gold">{fleet.name}</em>{/if}
	</h2>
	{#if teams.length > 1}
		<nav
			class="flex flex-wrap gap-1.5 text-[0.8rem]"
			aria-label="Fleets"
			data-testid="members-fleets"
		>
			{#each teams as f (f.id)}
				<a
					class="rounded-full border px-3 py-1 {f.slug === fleet.slug
						? 'border-gold/50 bg-gold/10 text-foreground'
						: 'text-muted-foreground hover:text-foreground'}"
					href="/fleet?fleet={encodeURIComponent(f.slug)}"
					data-sveltekit-noscroll
					aria-current={f.slug === fleet.slug ? 'page' : undefined}>{f.name}</a
				>
			{/each}
		</nav>
	{/if}
	<span class="flex-1"></span>
	<button
		type="button"
		class="inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-[0.8rem] {live
			? 'border-success/35 bg-success/10 text-success'
			: 'text-muted-foreground'}"
		title={live ? 'Pause the live events' : 'Resume the live events'}
		aria-pressed={live}
		onclick={() => (live = !live)}
		data-testid="members-live"
		><span
			class="size-2 rounded-full {live ? 'animate-pulse bg-success' : 'bg-muted-foreground'}"
			aria-hidden="true"
		></span>{live ? 'Live events' : 'Events paused'}</button
	>
	{#if canManage && handoff}
		<Button
			class="bg-gold font-semibold whitespace-nowrap text-background hover:bg-gold/90"
			onclick={() => (inviting = !inviting)}
			data-testid="members-invite">+ Invite member</Button
		>
	{/if}
</div>

{#if inviting && canManage && handoff}
	<InvitePanel
		fleetName={fleet.name}
		{crew}
		{waiting}
		managers={owner}
		onclose={() => (inviting = false)}
		onsend={go}
	/>
{/if}
{#if note}<p class="mt-3 text-sm text-muted-foreground" role="status" data-testid="members-note">
		{note}
	</p>{/if}
{#if sentHere}
	{@const steps = [
		{ key: 'invited', label: 'Invited', done: true },
		{ key: 'joined', label: 'Joined', done: !!progress?.joined },
		{
			key: 'connected',
			label:
				progress && !progress.known
					? 'Their first mate connects when they paste their pairing key'
					: 'First mate connected',
			done: aboard
		}
	]}
	<section
		class="mt-3 max-w-2xl rounded-xl border bg-card px-4 py-4 sm:px-5"
		aria-labelledby="invite-sent-title"
		data-testid="invite-sent"
	>
		<div class="flex items-start gap-3">
			<h3 class="min-w-0 flex-1 font-medium" id="invite-sent-title">
				Send this link to your teammate
			</h3>
			<button
				type="button"
				class="-mt-0.5 rounded-md p-1 text-muted-foreground hover:bg-muted/40 hover:text-foreground"
				aria-label="Close"
				onclick={() => (sent = null)}
				data-testid="invite-sent-close"><X class="size-4" aria-hidden="true" /></button
			>
		</div>
		<div class="mt-2.5 flex flex-wrap gap-2">
			<input
				class="min-w-0 flex-1 basis-56 rounded-md border bg-background px-3 py-2 font-mono text-[0.8rem]"
				readonly
				value={sentHere.welcome}
				aria-label="Welcome link"
				onfocus={(e) => e.currentTarget.select()}
				bind:this={welcomeField}
				data-testid="invite-welcome"
			/>
			<Button variant="outline" onclick={copyWelcome} data-testid="invite-copy"
				><Copy class="size-4" aria-hidden="true" />{copied === 'copied' ? 'Copied' : 'Copy'}</Button
			>
		</div>
		<p class="mt-1.5 text-[0.8rem] text-muted-foreground" role="status">
			It works only for the person you invited.{copied === 'selected'
				? ' Selected: press ⌘C or Ctrl+C to copy it.'
				: ''}
		</p>
		<ol
			class="m-0 mt-4 flex list-none flex-wrap gap-x-3 gap-y-2 p-0 text-[0.8rem]"
			data-testid="invite-track"
		>
			{#each steps as s, i (s.key)}
				<li class="flex items-center gap-2" data-step={s.key} data-done={s.done}>
					{#if i}<i
							class="w-5 border-t {s.done ? 'border-gold/60' : 'border-muted-foreground/40'}"
							aria-hidden="true"
						></i>{/if}
					<span
						class="grid size-5 shrink-0 place-items-center rounded-full border {s.done
							? 'border-gold/60 bg-gold/10 text-gold'
							: 'border-muted-foreground/40'}"
						aria-hidden="true"
						>{#if s.done}<Check class="size-3" />{/if}</span
					>
					<span class={s.done ? 'text-foreground' : 'text-muted-foreground'}
						>{s.label}<span class="sr-only">{s.done ? ' (done)' : ' (not yet)'}</span></span
					>
				</li>
			{/each}
		</ol>
		{#if aboard}
			<p class="mt-3 text-sm" data-testid="invite-aboard">
				{progress?.who ?? 'They'} is in {fleet.name}, and their first mate is connected.
			</p>
		{/if}
	</section>
{/if}

{#if !people.ok}
	<p class="mt-5 text-sm text-danger" role="alert" data-testid="members-error">
		{people.message}
		{#if people.manage}<a
				class="font-medium underline"
				href={people.manage}
				target="_blank"
				rel="noreferrer noopener">Open it on Fleetyard ↗</a
			>{/if}
	</p>
	<div class="mt-6 lg:ml-auto lg:w-[380px]">{@render rail(events)}</div>
{:else}
	<div
		class="mt-4 grid grid-cols-2 divide-x rounded-xl border bg-card sm:grid-cols-4"
		data-testid="members-glance"
	>
		{@render count(glance.members, null, 'Members', '')}
		{@render count(glance.shipsOnline, glance.ships, 'Ships online', 'text-success')}
		{@render count(glance.tasks, null, 'Tasks moving', '')}
		{@render count(landed, null, 'Landed today', 'text-gold')}
	</div>

	<div class="mt-6 grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
		<div class="min-w-0">
			<div class="mb-3 flex items-baseline justify-between gap-3">
				<h3 class="text-[1.0625rem] font-medium">Crew</h3>
				<span class="text-[0.8rem] text-muted-foreground"
					>{alone
						? 'just you'
						: `${glance.members} · ${glance.shipsOnline} ${glance.shipsOnline === 1 ? 'ship' : 'ships'} online`}</span
				>
			</div>
			<ul
				class="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3.5 p-0"
				data-testid="members-roster"
			>
				{#each crew as m (m.id)}
					{@const line = shipLine(m)}
					<li
						class="flex flex-col items-center rounded-xl border bg-card px-3.5 pt-5 pb-3.5 text-center transition-colors {m
							.ships.length && !m.online
							? 'opacity-70'
							: ''} {open === m.id || hover === m.id || flash.has(m.id) ? 'border-gold/60' : ''}"
						data-member={m.id}
						data-online={m.online}
						onmouseenter={() => (hover = m.id)}
						onmouseleave={() => (hover = null)}
					>
						<MemberFace name={m.name} online={m.online} />
						<b class="mt-3 font-semibold">{m.name}{m.you ? ' (you)' : ''}</b>
						<span
							class="mt-1 rounded border px-1.5 py-px text-[0.65rem] tracking-[0.12em] uppercase {m.role ===
								'owner' || m.role === 'admin'
								? 'border-gold/50 text-gold'
								: 'text-muted-foreground'}">{memberRole(m.role)}</span
						>
						<span class="mt-2.5 min-h-[2.4rem] text-xs leading-snug text-muted-foreground">
							{#if !line}No ship in the fleet yet
							{:else if !m.online}<b class="font-medium text-foreground/80">{line.name}</b> is
								offline{lastSeen(m) ? ` · seen ${ago(lastSeen(m), tick)}` : ''}
							{:else}On <b class="font-medium text-foreground/80">{line.name}</b>{line.version
									? ` · Wheelhouse ${line.version}`
									: ''}{line.more ? ` · +${line.more} more` : ''}{/if}
						</span>
						{#if line}
							<span
								class="mt-2 flex items-center gap-1.5"
								title="{m.you ? 'This Mac' : line.name} → {gateway} → {fleet.name}"
								data-testid="member-route"
								><i class="size-1.5 rounded-full {m.online ? 'bg-success' : 'bg-muted-foreground'}"
								></i><i
									class="w-7 border-t-[1.5px] {m.online
										? 'border-success/60'
										: 'border-dashed border-muted-foreground/60'}"
								></i><i class="size-2 rounded-full border-[1.5px] border-muted-foreground"></i><i
									class="w-7 border-t-[1.5px] {m.online
										? 'border-success/60'
										: 'border-dashed border-muted-foreground/60'}"
								></i><i class="size-1.5 rounded-full bg-gold"></i></span
							>
						{/if}
						{#if m.current.length}
							{@const t = m.current.find(moving) ?? m.current[0]}
							<span
								class="mt-1.5 line-clamp-2 text-xs leading-snug text-foreground/80"
								data-testid="member-now"
								title={t.task.title}
								>{t.task.title}{#if t.step}<span class="text-gold">{` · ${t.step}`}</span
									>{/if}</span
							>
						{/if}
						<button
							type="button"
							class="mt-3 inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-[0.8rem] hover:border-gold/50 hover:text-foreground {open ===
							m.id
								? 'border-gold/50 text-foreground'
								: 'text-muted-foreground'}"
							onclick={() => (open = m.id)}
							aria-haspopup="dialog"
							data-testid="member-open"
							><span
								class="font-title text-lg leading-none {m.online && m.tasks
									? 'text-gold'
									: 'text-muted-foreground'}">{m.online ? m.tasks : '–'}</span
							>{` ${m.online ? (m.tasks === 1 ? 'task' : 'tasks') : 'no tasks'} ›`}</button
						>
						{#if m.online && m.tasks}
							<span class="mt-2 flex gap-1" aria-hidden="true">
								{#each Array.from({ length: Math.min(m.tasks, 8) }, (_, i) => i) as i (i)}
									<i class="size-1.5 rounded-full bg-gold"></i>
								{/each}
							</span>
						{/if}
					</li>
				{/each}
				{#if alone && canManage && handoff}
					<li class="contents">
						<button
							type="button"
							class="flex min-h-52 flex-col items-center justify-center rounded-xl border border-dashed bg-card px-3.5 py-5 text-center hover:border-gold/50"
							onclick={() => (inviting = true)}
						>
							<span
								class="grid size-14 place-items-center rounded-full border border-dashed border-gold/60 text-xl text-gold"
								aria-hidden="true">+</span
							>
							<span class="mt-3 font-title text-xl"
								>Bring in your <em class="text-gold">crew</em></span
							>
							<span class="mt-2 text-xs text-muted-foreground"
								>Invite people by email or GitHub. Their ships show here with how they are doing.</span
							>
						</button>
					</li>
				{/if}
			</ul>

			{#if canManage}
				<div class="mt-7 mb-3 flex items-baseline justify-between gap-3">
					<h3 class="text-[1.0625rem] font-medium">Waiting invites</h3>
					<span class="text-[0.8rem] text-muted-foreground">not yet accepted</span>
				</div>
				<div class="rounded-xl border bg-card" data-testid="members-waiting">
					{#if waiting.length}
						<ul class="m-0 list-none divide-y p-0">
							{#each waiting as w (w.id)}
								<li class="flex flex-wrap items-center gap-3 px-4 py-3" data-invite={w.id}>
									<span class="min-w-0 flex-1">
										<b class="block truncate font-medium"
											>{w.address ?? 'A link anyone signed in can use'}</b
										>
										<span class="block text-[0.8rem] text-muted-foreground"
											>{memberRole(w.role)}{w.createdAt
												? ` · sent ${ago(w.createdAt, tick)}`
												: ''}{w.expiresAt
												? ` · expires ${new Date(w.expiresAt).toLocaleDateString([], { day: 'numeric', month: 'short' })}`
												: ''}</span
										>
									</span>
									{#if handoff}<a
											class="rounded-md border border-danger/45 px-2.5 py-1 text-[0.8rem] text-danger hover:bg-danger/10"
											href={handoff({ action: 'cancel', invite: w.id })}
											target={away}
											rel={away ? 'noreferrer noopener' : undefined}
											data-testid="invite-cancel">Cancel invite…</a
										>{/if}
								</li>
							{/each}
						</ul>
					{:else}
						<p class="px-4 py-3.5 text-sm text-muted-foreground">No invites waiting.</p>
					{/if}
				</div>
			{:else}
				<p
					class="mt-5 flex items-center gap-2 text-[0.8rem] text-muted-foreground"
					data-testid="members-member-note"
				>
					<Lock class="size-4" aria-hidden="true" />Managers invite and remove members. You’re a {memberRole(
						fleet.role
					)} of {fleet.name}.
				</p>
			{/if}
		</div>

		<div class="min-w-0 lg:sticky lg:top-3">{@render rail(events)}</div>
	</div>
{/if}

<MemberDrawer
	{member}
	events={feed.filter((e) => e.member.id === member?.id).slice(0, 8)}
	{gateway}
	{handoff}
	{away}
	{canManage}
	{owner}
	now={tick}
	onclose={() => (open = null)}
/>

{#snippet count(n: number | null, of: number | null, label: string, tone: string)}
	<div class="px-2 py-4 text-center">
		<span
			class="block font-title text-3xl leading-none {n !== null ? tone : 'text-muted-foreground'}"
			>{n ?? '—'}{#if of !== null}<span class="text-base text-muted-foreground">{` / ${of}`}</span
				>{/if}</span
		>
		<span class="mt-1.5 block text-xs text-muted-foreground">{label}</span>
		{#if n === null}<span class="mt-0.5 block text-[0.7rem] text-muted-foreground/80"
				>not reported yet</span
			>{/if}
	</div>
{/snippet}

{#snippet events()}
	<div data-testid="members-feed">
		<p class="flex items-center gap-2 border-b px-4 py-2.5 text-[0.8rem] text-muted-foreground">
			<span
				class="size-2 rounded-full {live ? 'animate-pulse bg-success' : 'bg-muted-foreground'}"
				aria-hidden="true"
			></span>{live
				? `Live · events from each ship, through ${gateway}`
				: 'Paused · resume to hear from the ships again'}
		</p>
		<div class="max-h-[520px] overflow-y-auto px-4 pt-1 pb-1.5">
			<ShipFeed events={feed} now={tick} {fresh} empty="Nothing from their ships yet." />
		</div>
		<p class="flex items-start gap-2 border-t px-4 py-3 text-[0.8rem] text-muted-foreground">
			<Lock class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" /><span
				>Ships share whether they are connected, their Wheelhouse version and how many tasks are
				moving. Where a member shares their work, their ships add each task’s title, step and PR,
				and the names and links of its screenshots, documents and previews. Never code, chat or
				files.</span
			>
		</p>
	</div>
{/snippet}
