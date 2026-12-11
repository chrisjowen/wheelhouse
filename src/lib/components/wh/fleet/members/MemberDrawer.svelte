<script lang="ts">
	import { Dialog } from 'bits-ui';
	import { X } from '@lucide/svelte';
	import { ago } from '$lib/format';
	import { lastSeen, memberRole, type CrewMember, type ShipEvent } from '$lib/fleetmembers';
	import MemberFace from './MemberFace.svelte';
	import ShipFeed from './ShipFeed.svelte';

	/**
	 * A member's side drawer on Fleet → Members: what their ships report about tasks, each
	 * ship (its Wheelhouse, Firstmate and connection), and the latest from those ships. For the
	 * fleet's owners and managers, removing them, which Fleetyard does. Esc, the backdrop or
	 * Close shuts it.
	 */
	let {
		member,
		events,
		gateway,
		manage,
		canManage,
		now,
		onclose
	}: {
		member: CrewMember | null;
		events: ShipEvent[];
		gateway: string;
		/** The fleet's People page on Fleetyard. */
		manage: string | null;
		canManage: boolean;
		now: number;
		onclose: () => void;
	} = $props();

	const first = (name: string) => name.split(/\s+/)[0] || name;
	const label =
		'mb-2.5 text-[0.7rem] font-medium tracking-[0.16em] text-muted-foreground uppercase';
</script>

<Dialog.Root open={!!member} onOpenChange={(open) => !open && onclose()}>
	<Dialog.Portal>
		<Dialog.Overlay
			class="fixed inset-0 z-50 bg-black/45 duration-200 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0"
		/>
		<Dialog.Content
			class="fixed inset-y-0 right-0 z-50 flex w-full flex-col overflow-y-auto border-l border-hair bg-card text-foreground shadow-2xl duration-300 outline-none sm:w-[400px] data-open:animate-in data-open:slide-in-from-right data-closed:animate-out data-closed:slide-out-to-right"
			data-testid="member-drawer"
		>
			{#if member}
				<div class="flex items-center gap-3.5 border-b px-5 py-5">
					<MemberFace name={member.name} online={member.online} size="md" />
					<div class="min-w-0 flex-1">
						<Dialog.Title class="block truncate font-title text-2xl leading-tight"
							>{member.name}</Dialog.Title
						>
						<Dialog.Description class="block truncate text-[0.8rem] text-muted-foreground"
							>{memberRole(member.role)}{member.login ? ` · @${member.login}` : ''} · {member.online
								? 'Online'
								: 'Offline'}</Dialog.Description
						>
					</div>
					<Dialog.Close
						class="grid size-9 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
						aria-label="Close"><X class="size-5" aria-hidden="true" /></Dialog.Close
					>
				</div>

				<section class="border-b px-5 py-4" data-testid="member-tasks">
					<h3 class={label}>Current tasks</h3>
					{#if !member.ships.length}
						<p class="text-sm text-muted-foreground">No ship in the fleet yet.</p>
					{:else if !member.online}
						<p class="text-sm text-muted-foreground">
							Ship offline{lastSeen(member) ? ` · seen ${ago(lastSeen(member), now)}` : ''}. Tasks
							show again when it reconnects.
						</p>
					{:else}
						<p class="text-sm">
							<span class="font-title text-2xl text-gold">{member.tasks}</span>
							{member.tasks === 1 ? 'task' : 'tasks'} moving
						</p>
						<p class="mt-2 text-[0.8rem] text-muted-foreground">
							Ships report how many tasks are moving, not which: task names and steps don’t reach
							the fleet yet.
						</p>
					{/if}
				</section>

				<section class="border-b px-5 py-4" data-testid="member-ships">
					<h3 class={label}>{member.ships.length > 1 ? 'Ships' : 'Ship'}</h3>
					{#each member.ships as s (s.id)}
						<dl
							class="m-0 grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5 text-[0.8rem] [&:not(:first-of-type)]:mt-4 [&:not(:first-of-type)]:border-t [&:not(:first-of-type)]:pt-4"
						>
							<dt class="text-muted-foreground">Name</dt>
							<dd class="m-0">
								{s.name} · {s.kind === 'hosted' ? 'hosted' : 'their computer'}{s.thisShip
									? ' · this Mac'
									: ''}
							</dd>
							<dt class="text-muted-foreground">Wheelhouse</dt>
							<dd class="m-0">{s.version ?? 'not reported'}</dd>
							<dt class="text-muted-foreground">Firstmate</dt>
							<dd class="m-0">
								{s.firstmate ? 'linked' : 'not linked'}{s.online && s.tasks !== null
									? ` · ${s.tasks} ${s.tasks === 1 ? 'task' : 'tasks'} moving`
									: ''}
							</dd>
							<dt class="text-muted-foreground">Gateway</dt>
							<dd class="m-0">
								{gateway} · {s.online
									? s.word.toLowerCase()
									: `not connected${s.lastSeenAt ? ` · seen ${ago(s.lastSeenAt, now)}` : ''}`}
							</dd>
							{#if s.since}
								<dt class="text-muted-foreground">Joined the fleet</dt>
								<dd class="m-0">{ago(s.since, now)}</dd>
							{/if}
						</dl>
					{:else}
						<p class="text-sm text-muted-foreground">
							No ship in the fleet yet. It shows here once they connect one.
						</p>
					{/each}
				</section>

				<section class="border-b px-5 py-4">
					<h3 class={label}>From {member.ships.length > 1 ? 'these ships' : 'this ship'}</h3>
					<ShipFeed {events} {now} empty="Nothing from their ships yet." />
				</section>

				{#if canManage && !member.you && member.role !== 'owner' && manage}
					<section class="px-5 py-4">
						<a
							class="inline-flex items-center rounded-md border px-3 py-2 text-sm hover:bg-muted"
							href={manage}
							target="_blank"
							rel="noreferrer noopener"
							data-testid="member-remove">Remove {first(member.name)} on Fleetyard ↗</a
						>
						<p class="mt-2 text-[0.8rem] text-muted-foreground">
							Roles and removing people are changed on Fleetyard, behind your passkey.
						</p>
					</section>
				{:else if member.you}
					<p class="px-5 py-4 text-[0.8rem] text-muted-foreground">This is you.</p>
				{/if}
			{/if}
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
