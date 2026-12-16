<script lang="ts">
	import { onMount } from 'svelte';
	import { ArrowUpRight, ChevronRight, KeyRound, Lock, Plus } from '@lucide/svelte';
	import { vaultChange, vaultList, type VaultList } from '$lib/client/simple';
	import { ago } from '$lib/tv';
	import { andList, SECRET_NAME, storeWhere, type VaultChange } from '$lib/vault';

	/**
	 * The vault by name, on the phone: every secret, the projects it is granted to and
	 * when it was set and last used. Add a secret, replace a value, tick or untick a
	 * project, remove one. A value is typed here, sent once with its change and
	 * forgotten; none is ever shown or read back. Through Wheelhouse Cloud each change
	 * asks for the captain's passkey (lib/client/passkey.svelte.ts).
	 */
	let { token, full, now }: { token: string; full: string; now: number } = $props();

	let list = $state<VaultList | null>(null);
	let problem = $state<string | null>(null);
	let open = $state<string | null>(null);
	let adding = $state(false);
	let busy = $state(false);
	let error = $state<string | null>(null);
	let notice = $state<string | null>(null);
	let name = $state('');
	let value = $state('');
	let grants = $state<string[]>([]);
	let replacing = $state(false);

	async function load() {
		const r = await vaultList();
		if ('message' in r) problem = r.message;
		else {
			list = r;
			problem = r.problem;
		}
	}
	onMount(() => void load());

	async function send(change: VaultChange): Promise<boolean> {
		busy = true;
		error = null;
		notice = null;
		const r = await vaultChange(token, change);
		busy = false;
		if (!r.ok) {
			error = r.message;
			return false;
		}
		notice = r.message ?? 'Done.';
		if (r.secrets && list) list = { ...list, secrets: r.secrets };
		else void load();
		return true;
	}

	async function add(e: SubmitEvent) {
		e.preventDefault();
		if (!SECRET_NAME.test(name)) {
			error = 'Use letters, digits and underscores, not starting with a digit, like VERCEL_TOKEN.';
			return;
		}
		if (!value) return;
		const change: VaultChange = { action: 'set', name, value, projects: grants };
		// The value leaves the page with this change; the form forgets it whatever the answer.
		value = '';
		if (await send(change)) {
			adding = false;
			open = change.name;
		}
	}

	async function replace(e: SubmitEvent, secret: string) {
		e.preventDefault();
		if (!value) return;
		const change: VaultChange = { action: 'set', name: secret, value, projects: [] };
		value = '';
		if (await send(change)) replacing = false;
	}

	function startAdd() {
		adding = true;
		open = null;
		name = '';
		value = '';
		grants = [];
		error = null;
		notice = null;
	}
</script>

<section class="screen" aria-label="Vault">
	<header class="hdr">
		<div class="bar">
			<span class="caps">The vault</span>
			<div class="end">
				<a class="pill icon" href={full} data-sveltekit-reload aria-label="Full Wheelhouse"
					><ArrowUpRight size={15} aria-hidden="true" /></a
				>
			</div>
		</div>
		<h1>Secrets <em>by name</em></h1>
		<div class="sub">
			Values stay in {storeWhere(list?.status ?? null)}; nothing here ever shows one.
		</div>
	</header>

	{#if !adding}
		<div class="acts">
			<button
				type="button"
				class="btn big gold"
				disabled={list ? !list.status.canStore : true}
				onclick={startAdd}><Plus size={18} aria-hidden="true" />Add a secret</button
			>
			{#if list && !list.status.canStore && list.status.reason}<div class="why">
					{list.status.reason}
				</div>{/if}
		</div>
	{:else}
		<form class="callout plain" style="margin-top:14px" onsubmit={add}>
			<h4>Add a secret</h4>
			<label class="field"
				><span>Name</span><input
					bind:value={name}
					autocapitalize="characters"
					autocomplete="off"
					spellcheck="false"
					placeholder="VERCEL_TOKEN"
					required
				/></label
			>
			<label class="field"
				><span>Value</span><input
					type="password"
					bind:value
					autocomplete="off"
					required
					placeholder="Paste or type it"
				/></label
			>
			{#if list?.projects.length}
				<div class="field"><span>Projects that may use it</span></div>
				<div class="grants">
					{#each list.projects as p (p)}
						<label class="grant"><input type="checkbox" value={p} bind:group={grants} />{p}</label>
					{/each}
				</div>
			{/if}
			<div class="row2" style="margin-top:14px">
				<button type="button" class="btn" onclick={() => (adding = false)}>Cancel</button>
				<button type="submit" class="btn gold" disabled={busy || !name || !value}
					><Lock size={16} aria-hidden="true" />Store it</button
				>
			</div>
		</form>
	{/if}
	{#if error}<p class="err" role="alert">{error}</p>{/if}
	{#if notice}<p class="ok" role="status">{notice}</p>{/if}

	{#if problem}<p class="empty">{problem}</p>{/if}
	{#if list}
		<div class="sec">
			<span class="caps">Secrets <span class="n">{list.secrets.length}</span></span><span
				class="rule"
			></span>
		</div>
		{#each list.secrets as s (s.name)}
			<button
				type="button"
				class="secret"
				aria-expanded={open === s.name}
				onclick={() => {
					open = open === s.name ? null : s.name;
					replacing = false;
					error = null;
					notice = null;
				}}
			>
				<span class="nm"
					><KeyRound size={15} class="t-gold" aria-hidden="true" />{s.name}<ChevronRight
						class="chev"
						size={18}
						aria-hidden="true"
					/></span
				>
				<small
					>{s.projects.length ? andList(s.projects) : 'No project may use it'} · set {ago(
						s.updatedAt,
						now
					)} ago{s.lastUsedAt ? ` · used ${ago(s.lastUsedAt, now)} ago` : ''}</small
				>
			</button>
			{#if open === s.name}
				<div class="callout plain" style="margin:10px 0 6px">
					<h4>Who may use it</h4>
					<div class="grants">
						{#each list.projects as p (p)}
							<label class="grant"
								><input
									type="checkbox"
									checked={s.projects.includes(p)}
									disabled={busy}
									onchange={(e) =>
										void send({
											action: e.currentTarget.checked ? 'grant' : 'revoke',
											name: s.name,
											projects: [p]
										})}
								/>{p}</label
							>
						{/each}
					</div>
					{#if replacing}
						<form onsubmit={(e) => replace(e, s.name)}>
							<label class="field"
								><span>New value</span><input
									type="password"
									bind:value
									autocomplete="off"
									required
								/></label
							>
							<div class="row2" style="margin-top:12px">
								<button type="button" class="btn" onclick={() => (replacing = false)}>Cancel</button
								>
								<button type="submit" class="btn gold" disabled={busy || !value}>Replace</button>
							</div>
						</form>
					{:else}
						<div class="row2" style="margin-top:12px">
							<button
								type="button"
								class="btn"
								disabled={busy || !list.status.canStore}
								onclick={() => {
									replacing = true;
									value = '';
								}}>Replace value</button
							>
							<button
								type="button"
								class="btn"
								disabled={busy}
								onclick={() => {
									if (confirm(`Remove ${s.name}? Its value and grants are deleted.`))
										void send({ action: 'remove', name: s.name }).then((ok) => {
											if (ok) open = null;
										});
								}}>Remove…</button
							>
						</div>
					{/if}
				</div>
			{/if}
		{:else}
			<p class="empty">The vault is empty. Add the first secret above.</p>
		{/each}
	{:else if !problem}
		<p class="empty">Reading the vault…</p>
	{/if}
</section>
