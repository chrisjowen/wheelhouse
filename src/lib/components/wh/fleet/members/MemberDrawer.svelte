<script lang="ts">
	import { Dialog } from 'bits-ui';
	import { X } from '@lucide/svelte';
	import { ago } from '$lib/format';
	import {
		lastSeen,
		memberRole,
		type CrewMember,
		type Handoff,
		type ShipEvent
	} from '$lib/fleetmembers';
	import { prName } from '$lib/shipevents';
	import MemberFace from './MemberFace.svelte';
	import ShipFeed from './ShipFeed.svelte';

	/**
	 * A member's side drawer on Fleet → Members: their current tasks as their ships told the
	 * fleet (each one's step on its passage, its PR, its screenshots, documents and previews),
	 * or how many are moving where their ships tell only that; each
	 * ship (its Wheelhouse, Firstmate and connection), and the latest from those ships. For the
	 * fleet's owners, changing their role; for owners and managers, removing them (a manager
	 * removes Members only). Fleetyard does both once the captain confirms with their passkey.
	 * Esc, the backdrop or Close shuts it.
	 */
	let {
		member,
		events,
		gateway,
		handoff,
		away,
		canManage,
		owner,
		now,
		onclose
	}: {
		member: CrewMember | null;
		events: ShipEvent[];
		gateway: string;
		/** Fleetyard's hand-off page for a change; null where the gateway isn't known. */
		handoff: ((change: Handoff) => string) | null;
		/** Where hand-off links open: a new tab when Fleetyard can't bring the captain back. */
		away: '_blank' | undefined;
		canManage: boolean;
		/** The captain owns the fleet: they change roles and remove Managers too. */
		owner: boolean;
		now: number;
		onclose: () => void;
	} = $props();

	const changesRole = $derived(
		!!member && !!handoff && owner && !member.you && member.role !== 'owner'
	);
	const removes = $derived(
		!!member &&
			!!handoff &&
			canManage &&
			!member.you &&
			member.role !== 'owner' &&
			(owner || member.role === 'member')
	);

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
					{#if member.current.length}
						<ul class="m-0 list-none space-y-3 p-0">
							{#each member.current as t (t.task.id)}
								<li class="rounded-lg border px-3 py-2.5" data-task={t.task.id}>
									<div class="flex items-start justify-between gap-2">
										<b class="min-w-0 text-sm leading-snug font-medium">{t.task.title}</b>
										{#if t.step}<span
												class="shrink-0 rounded border border-gold/50 px-1.5 py-px text-[0.65rem] tracking-[0.08em] text-gold uppercase"
												data-testid="task-step">{t.step}</span
											>{/if}
									</div>
									<p class="mt-0.5 text-[0.75rem] text-muted-foreground">
										{t.task.project ?? 'No project'}{t.ship ? ` · ${t.ship.name}` : ''}{t.at
											? ` · ${ago(t.at, now)}`
											: ''}
									</p>
									{#if t.passage.length > 1}
										{@const at = t.step ? t.passage.indexOf(t.step) : -1}
										<ol
											class="mt-2 flex list-none gap-1 p-0"
											aria-label="Passage: {t.passage.join(', ')}"
										>
											{#each t.passage as step, i (i)}
												<li
													class="h-1 flex-1 rounded-full {i <= at ? 'bg-gold' : 'bg-muted'}"
													title={step}
												></li>
											{/each}
										</ol>
									{/if}
									{#if t.pr}
										<a
											class="mt-2 inline-block text-[0.8rem] text-gold hover:underline"
											href={t.pr.url}
											target="_blank"
											rel="noreferrer noopener"
											data-testid="task-pr"
											>{prName(t.pr)}{t.pr.title ? ` · ${t.pr.title}` : ''} · {t.pr.state} ↗</a
										>
									{/if}
									{#if t.items.length}
										<ul class="m-0 mt-1.5 list-none space-y-0.5 p-0 text-[0.75rem]">
											{#each t.items.slice(0, 4) as item, i (i)}
												<li class="truncate text-muted-foreground">
													<span class="capitalize">{item.kind}</span>:
													{#if item.url && !item.local}<a
															class="text-foreground/80 hover:underline"
															href={item.url}
															target="_blank"
															rel="noreferrer noopener">{item.name} ↗</a
														>{:else}<span class="text-foreground/80">{item.name}</span> · on their computer{/if}
												</li>
											{/each}
										</ul>
									{/if}
								</li>
							{/each}
						</ul>
					{:else if !member.ships.length}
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
							Their ships report how many tasks are moving, not which: {first(member.name)} doesn’t share
							their work with the fleet.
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

				{#if (changesRole || removes) && handoff}
					{@const next = member.role === 'admin' ? 'member' : 'manager'}
					<section class="flex flex-wrap gap-2 px-5 py-4">
						{#if changesRole}
							<a
								class="inline-flex items-center rounded-md border px-3 py-2 text-sm hover:bg-muted"
								href={handoff({ action: 'role', person: member.id, role: next })}
								target={away}
								rel={away ? 'noreferrer noopener' : undefined}
								data-testid="member-role"
								>Make {first(member.name)} a {next === 'manager' ? 'Manager' : 'Member'}</a
							>
						{/if}
						{#if removes}
							<a
								class="inline-flex items-center rounded-md border px-3 py-2 text-sm text-danger hover:bg-muted"
								href={handoff({ action: 'remove', person: member.id })}
								target={away}
								rel={away ? 'noreferrer noopener' : undefined}
								data-testid="member-remove">Remove {first(member.name)}</a
							>
						{/if}
						<p class="mt-1 w-full text-[0.8rem] text-muted-foreground">
							Fleetyard shows the change and makes it once you confirm with your passkey{away
								? '.'
								: ', then brings you back here.'}
						</p>
					</section>
				{:else if member.you}
					<p class="px-5 py-4 text-[0.8rem] text-muted-foreground">This is you.</p>
				{/if}
			{/if}
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>
