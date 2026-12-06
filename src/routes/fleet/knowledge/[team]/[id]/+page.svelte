<script lang="ts">
	import { ArrowRight, ChevronDown, ExternalLink, KeyRound, Send } from '@lucide/svelte';
	import { ago } from '$lib/format';
	import { apiLabel, kindStyle, shortName, splitTitle } from '$lib/knowledge-portal';
	import {
		factsOf,
		newest,
		portalHref,
		recordName,
		relWords,
		type PortalLink,
		type PortalRecordAnswer,
		type PortalResult
	} from '$lib/portal';
	import KindMark from '$lib/components/wh/knowledge-portal/KindMark.svelte';
	import Receipt from '$lib/components/wh/portal/Receipt.svelte';
	import Ticked from '$lib/components/wh/portal/Ticked.svelte';

	/**
	 * One record of the team's knowledge on one page, drawn more than written: what it is and
	 * four facts about it (owner, code, built with, how sure); how it connects, called by → it →
	 * what it calls; the APIs it exposes as cards; how callers sign in; how it touches the
	 * captain; the evidence behind it; what is not known yet; and every fact, folded away.
	 */
	let { data } = $props();
	const team = $derived(data.team as string);
	const result = $derived(data.record as PortalResult<PortalRecordAnswer> | null);
	const now = Date.now();

	const r = $derived(result?.ok ? result.value.record : null);
	const teamName = $derived(result?.ok ? result.value.team.name : team);
	const name = $derived(r ? splitTitle(recordName(r)).name : '');
	const facts = $derived(r ? factsOf(r) : []);
	const attr = $derived(new Map((r?.attributes ?? []).map((a) => [a.key, a.value])));
	const linksOf = (rel: string[], direction: 'in' | 'out') =>
		r?.links.filter((l) => rel.includes(l.rel) && l.direction === direction) ?? [];
	/** The service an API is part of. */
	const partOf = $derived(linksOf(['exposes'], 'in')[0] ?? null);
	const repo = $derived(linksOf(['lives_in'], 'out')[0] ?? null);
	const flags = $derived(linksOf(['gated_by'], 'out'));
	const calledBy = $derived(linksOf(['calls', 'depends_on'], 'in'));
	const reaches = $derived(linksOf(['calls', 'depends_on'], 'out'));
	const apis = $derived(linksOf(['exposes'], 'out'));
	const SHOWN = new Set(['calls', 'depends_on', 'exposes', 'lives_in', 'gated_by', 'owned_by']);
	/** The rest of its links, by what they say: documents, deploys, runs in, … */
	const others = $derived(
		Object.entries(
			Object.groupBy(
				(r?.links ?? []).filter((l) => !SHOWN.has(l.rel)),
				(l) => (l.direction === 'out' ? `It ${relWords(l.rel)}` : `${relWords(l.rel)} it`)
			)
		) as [string, PortalLink[]][]
	);
	/** What crews last noted of the record itself: a change in flight, as they filed it. */
	const change = $derived(r ? newest(r.evidence.filter((e) => e.note)) : null);
	const titleOf = (id: string) => r?.links.find((l) => l.id === id)?.title ?? id;
	const sure = $derived(
		r && r.confirmed.of ? Math.round((r.confirmed.facts / r.confirmed.of) * 100) : null
	);
	const signIn = $derived(
		(attr.get('auth') ?? '')
			.split(/;\s+|\.\s+(?=[A-Z])/)
			.map((s) => s.trim().replace(/\.$/, ''))
			.filter(Boolean)
			.slice(0, 4)
	);
	const LIFECYCLE: Record<string, { label: string; tone: string }> = {
		experimental: { label: 'Experimental', tone: 'var(--working)' },
		active: { label: 'Active', tone: 'var(--success)' },
		deprecated: { label: 'Deprecated', tone: 'var(--danger)' },
		retired: { label: 'Retired', tone: 'var(--muted-foreground)' }
	};
	const life = $derived(attr.get('lifecycle') ? LIFECYCLE[attr.get('lifecycle')!] : null);
	const builtWith = $derived(
		attr.get('language') ?? attr.get('engine') ?? attr.get('package') ?? null
	);
	const HIDE = new Set(['lifecycle', 'auth', 'language']);
	const details = $derived((r?.attributes ?? []).filter((a) => !HIDE.has(a.key)));
	const label = (k: string) =>
		k
			.replace(/([a-z])([A-Z])/g, '$1 $2')
			.replace(/[_.]/g, ' ')
			.replace(/^./, (c) => c.toUpperCase());
	const crew = $derived(
		r
			? `/?draft=${encodeURIComponent(
					`Send a crew to find out, for ${teamName}’s knowledge, about ${name} (${r.id}): ${r.notKnown.join('; ')}. File what it finds with its evidence.`
				)}`
			: '/'
	);
</script>

<svelte:head><title>{r ? name : 'Knowledge'} · {teamName} · Wheelhouse</title></svelte:head>

{#snippet chip(l: PortalLink)}
	<a
		class="inline-flex max-w-full items-center gap-1.5 rounded-md border bg-card px-2.5 py-1 text-sm hover:border-gold/60"
		href={portalHref(team, l.id)}
		title={l.title}
		><span class="size-2 shrink-0 rounded-full" style="background: {kindStyle(l.type).tone}"
		></span><span class="truncate">{splitTitle(l.title).name}</span
		>{#if l.rel === 'depends_on'}<span class="shrink-0 text-[0.65rem] text-muted-foreground"
				>uses</span
			>{/if}</a
	>
{/snippet}

{#if !r}
	<p class="mt-6 max-w-prose text-sm" role="alert" data-testid="portal-error">
		{result && !result.ok ? result.message : ''}
	</p>
{:else}
	<section
		class="mt-6 rounded-lg border bg-card px-5 py-5"
		style="border-top: 3px solid {kindStyle(r.type).tone}"
		aria-labelledby="portal-title"
	>
		<div class="flex flex-wrap items-start gap-4">
			<KindMark type={r.type} size="lg" />
			<div class="min-w-0 flex-1 basis-60">
				<p class="mono-label">
					{kindStyle(r.type).one}{#if partOf}
						· <span data-testid="portal-part-of" class="normal-case"
							>Part of <a class="text-foreground hover:underline" href={portalHref(team, partOf.id)}
								>{splitTitle(partOf.title).name}</a
							>.</span
						>{/if}
				</p>
				<h2
					id="portal-title"
					class="mt-1 font-title text-[1.9rem] leading-tight break-words"
					data-testid="portal-title"
				>
					{name}
				</h2>
				{#if r.summary}<p
						class="mt-1 line-clamp-3 max-w-prose text-sm text-muted-foreground"
						title={r.summary}
					>
						<Ticked text={r.summary} />
					</p>{/if}
			</div>
			<div class="flex flex-wrap items-center gap-2">
				{#if life}<span
						class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs"
						style="color: {life.tone}; border-color: color-mix(in srgb, {life.tone} 40%, transparent)"
						data-testid="portal-lifecycle"
						><span class="size-1.5 rounded-full" style="background: {life.tone}"
						></span>{life.label}</span
					>{/if}
				{#if r.fullPage}<a
						class="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground"
						href={r.fullPage}
						target="_blank"
						rel="noreferrer"
						data-testid="portal-full-page"
						>Fleetyard<ExternalLink class="size-3.5" aria-hidden="true" /></a
					>{/if}
			</div>
		</div>

		<dl
			class="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-md border bg-hair lg:grid-cols-4"
		>
			<div class="bg-card px-3 py-2.5">
				<dt class="text-xs text-muted-foreground">Owner</dt>
				<dd class="mt-0.5 truncate text-sm font-medium" data-testid="portal-owner">
					{#if r.touchesYou.youOwn}You{:else if r.owners.length}{r.owners
							.map((o) => splitTitle(o.title).name)
							.join(', ')}{:else}<span class="font-normal text-muted-foreground">Not filed</span
						>{/if}
				</dd>
			</div>
			<div class="bg-card px-3 py-2.5">
				<dt class="text-xs text-muted-foreground">Code</dt>
				<dd class="mt-0.5 truncate font-mono text-sm">
					{#if repo}<a class="hover:underline" href={portalHref(team, repo.id)}
							>{splitTitle(repo.title).name}</a
						>{:else}<span class="font-sans text-muted-foreground">Not filed</span>{/if}
				</dd>
			</div>
			<div class="bg-card px-3 py-2.5">
				<dt class="text-xs text-muted-foreground">Built with</dt>
				<dd class="mt-0.5 truncate text-sm" title={builtWith ?? undefined}>
					{builtWith ?? '—'}
				</dd>
			</div>
			<div class="bg-card px-3 py-2.5">
				<dt class="text-xs text-muted-foreground">How sure</dt>
				<dd class="mt-0.5 text-sm">
					{#if sure !== null}
						<span class="font-medium">{sure}%</span>
						<span class="text-xs text-muted-foreground"
							>· {r.evidence.length} source{r.evidence.length === 1 ? '' : 's'}</span
						>
						<div class="mt-1 h-1 rounded-full bg-muted">
							<div class="h-full rounded-full bg-success" style="width: {sure}%"></div>
						</div>
					{:else}<span class="text-muted-foreground">{r.evidence.length} sources</span>{/if}
				</dd>
			</div>
		</dl>
	</section>

	<section class="mt-5 rounded-lg border bg-card" aria-labelledby="kn-connects">
		<h3 id="kn-connects" class="mono-label border-b border-hair px-4 py-3">How it connects</h3>
		<div
			class="grid items-center gap-3 px-4 py-4 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,0.8fr)_auto_minmax(0,1fr)]"
		>
			<div class="min-w-0">
				<p class="mb-2 text-xs text-muted-foreground">
					Called by <span class="font-mono">{calledBy.length}</span>
				</p>
				<div class="flex flex-wrap gap-1.5">
					{#each calledBy as l, i (i)}{@render chip(l)}{:else}<span
							class="rounded-md border border-dashed px-2.5 py-1 text-xs text-muted-foreground"
							>None filed</span
						>{/each}
				</div>
			</div>
			<ArrowRight class="mx-auto hidden size-5 text-muted-foreground md:block" aria-hidden="true" />
			<div
				class="rounded-lg border-2 px-3 py-3 text-center"
				style="border-color: {kindStyle(r.type).tone}; background: color-mix(in srgb, {kindStyle(
					r.type
				).tone} 8%, transparent)"
			>
				<p class="text-sm font-semibold break-words">{name}</p>
				<p class="text-xs text-muted-foreground">{kindStyle(r.type).one.toLowerCase()}</p>
			</div>
			<ArrowRight class="mx-auto hidden size-5 text-muted-foreground md:block" aria-hidden="true" />
			<div class="min-w-0">
				<p class="mb-2 text-xs text-muted-foreground">
					Calls and uses <span class="font-mono">{reaches.length}</span>
				</p>
				<div class="flex flex-wrap gap-1.5">
					{#each reaches as l, i (i)}{@render chip(l)}{:else}<span
							class="rounded-md border border-dashed px-2.5 py-1 text-xs text-muted-foreground"
							>None filed</span
						>{/each}
				</div>
			</div>
		</div>
		{#if others.length}
			<div class="grid gap-x-6 gap-y-3 border-t border-hair px-4 py-3 sm:grid-cols-2">
				{#each others as [what, ls] (what)}
					<div class="min-w-0">
						<p class="mb-1.5 text-xs text-muted-foreground first-letter:uppercase">{what}</p>
						<div class="flex flex-wrap gap-1.5">
							{#each ls.slice(0, 8) as l, i (i)}{@render chip(l)}{/each}
							{#if ls.length > 8}<span class="self-center text-xs text-muted-foreground"
									>+{ls.length - 8}</span
								>{/if}
						</div>
					</div>
				{/each}
			</div>
		{/if}
	</section>

	{#if apis.length}
		<section class="mt-5" aria-labelledby="kn-apis">
			<h3 id="kn-apis" class="mono-label mb-2">
				APIs it exposes <span class="font-mono">{apis.length}</span>
			</h3>
			<ul class="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
				{#each apis as a, i (i)}
					{@const t = splitTitle(a.title)}
					{@const api = apiLabel(t.name)}
					<li>
						<a
							class="flex h-full flex-col rounded-lg border bg-card px-3.5 py-2.5 hover:border-gold/60"
							href={portalHref(team, a.id)}
							style="border-left: 3px solid var(--working)"
						>
							<span class="truncate text-sm font-medium" title={a.title}>
								{#if api?.method}<span
										class="mr-1 rounded px-1 py-px font-mono text-[0.65rem] font-semibold"
										style="color: var(--working); background: color-mix(in srgb, var(--working) 12%, transparent)"
										>{api.method}</span
									>{api.label}{:else}{t.name}{/if}
							</span>
							{#if t.about}<span class="mt-1 line-clamp-2 text-xs text-muted-foreground"
									>{t.about}</span
								>{/if}
						</a>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	<div class="mt-5 grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
		<section
			class="min-w-0 rounded-lg border bg-card"
			aria-labelledby="kn-you"
			data-testid="portal-you"
		>
			<h3 id="kn-you" class="mono-label border-b border-hair px-4 py-3">You and {name}</h3>
			<dl class="divide-y divide-hair text-sm">
				<div class="grid gap-1 px-4 py-2.5 sm:grid-cols-[8rem_minmax(0,1fr)]">
					<dt class="text-muted-foreground">You call it</dt>
					<dd data-testid="portal-calls">
						{#if r.touchesYou.yoursCallIt.length}
							{#each r.touchesYou.yoursCallIt as t (t.id + (t.via ?? ''))}
								<p>
									Yes: your <a class="font-medium hover:underline" href={portalHref(team, t.id)}
										>{shortName(t.title)}</a
									>
									calls {#if t.via}<a class="hover:underline" href={portalHref(team, t.via)}
											>{titleOf(t.via)}</a
										>{:else}it{/if}.
								</p>
							{/each}
						{:else if r.touchesYou.youOwn}You own it.
						{:else if !r.touchesYou.known}<span class="text-muted-foreground"
								>Not known: no person is filed with your GitHub login.</span
							>
						{:else}No, as far as anyone filed.{/if}
					</dd>
				</div>
				{#if r.touchesYou.itCallsYours.length}
					<div class="grid gap-1 px-4 py-2.5 sm:grid-cols-[8rem_minmax(0,1fr)]">
						<dt class="text-muted-foreground">It calls yours</dt>
						<dd>
							{#each r.touchesYou.itCallsYours as t, i (t.id)}{i ? ', ' : ''}<a
									class="hover:underline"
									href={portalHref(team, t.id)}>{shortName(t.title)}</a
								>{/each}
						</dd>
					</div>
				{/if}
				<div class="grid gap-1 px-4 py-2.5 sm:grid-cols-[8rem_minmax(0,1fr)]">
					<dt class="text-muted-foreground">Latest change</dt>
					<dd data-testid="portal-change">
						{#if change}<Ticked text={change.note ?? ''} />
							<div class="mt-0.5"><Receipt evidence={change} {now} /></div>
						{:else}<span class="text-muted-foreground">None filed</span>{/if}
					</dd>
				</div>
				{#if r.touchesYou.yoursCallIt.length}
					<div class="grid gap-1 px-4 py-2.5 sm:grid-cols-[8rem_minmax(0,1fr)]">
						<dt class="text-muted-foreground">Are you ready?</dt>
						<dd data-testid="portal-ready">
							{#each r.touchesYou.yoursCallIt as t (t.id + (t.via ?? ''))}
								{@const said = newest(t.evidence.filter((e) => e.note))}
								<div>
									{#if said}
										{t.title}{#if t.via}, for {titleOf(t.via)}{/if}: <Ticked
											text={said.note ?? ''}
										/>
										<Receipt evidence={said} {now} />
									{:else}<span class="text-muted-foreground"
											>No crew has noted whether {t.title} is ready.</span
										>{/if}
								</div>
							{/each}
						</dd>
					</div>
				{/if}
				<div class="grid gap-1 px-4 py-2.5 sm:grid-cols-[8rem_minmax(0,1fr)]">
					<dt class="text-muted-foreground">Safe rollout</dt>
					<dd data-testid="portal-flag">
						{#if flags.length}Behind the flag {#each flags as f, i (f.id)}{i ? ', ' : ''}<code
									class="font-mono text-[0.85em]">{f.title}</code
								>{/each}{:else}<span class="text-muted-foreground">No flag filed</span>{/if}
					</dd>
				</div>
			</dl>
		</section>

		<div class="grid min-w-0 gap-5">
			{#if signIn.length}
				<section class="rounded-lg border bg-card" aria-labelledby="kn-auth">
					<h3 id="kn-auth" class="mono-label border-b border-hair px-4 py-3">
						How callers sign in
					</h3>
					<ul class="grid gap-2 px-4 py-3 sm:grid-cols-2">
						{#each signIn as s, i (i)}
							<li class="flex gap-2 rounded-md border bg-background/40 px-3 py-2 text-xs">
								<KeyRound class="mt-0.5 size-3.5 shrink-0 text-gold" aria-hidden="true" /><span
									>{s}</span
								>
							</li>
						{/each}
					</ul>
				</section>
			{/if}
			{#if r.notKnown.length}
				<section
					class="rounded-lg border border-dashed bg-card px-4 py-3"
					data-testid="portal-not-known"
				>
					<p class="mono-label">Not known yet</p>
					<div class="mt-2 flex flex-wrap items-center gap-1.5">
						{#each r.notKnown as n, i (i)}<span
								class="rounded-full border border-dashed px-2.5 py-0.5 text-xs text-muted-foreground"
								>{n}</span
							>{/each}
						<a
							class="ml-auto inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs hover:border-gold/60 hover:text-gold"
							href={crew}><Send class="size-3" aria-hidden="true" />Send a crew</a
						>
					</div>
				</section>
			{/if}
		</div>
	</div>

	<section class="mt-5 rounded-lg border bg-card" aria-labelledby="kn-evidence">
		<div class="flex items-baseline justify-between gap-3 border-b border-hair px-4 py-3">
			<h3 id="kn-evidence" class="mono-label">Evidence</h3>
			{#if r.updatedAt}<span class="text-xs text-muted-foreground"
					>last filed {ago(r.updatedAt, now)}</span
				>{/if}
		</div>
		{#if r.evidence.length}
			<ul class="divide-y divide-hair">
				{#each r.evidence as e, i (i)}
					<li class="px-4 py-2.5 text-sm">
						{#if e.note}<p class="mb-0.5"><Ticked text={e.note} /></p>{/if}
						<Receipt evidence={e} {now} />
					</li>
				{/each}
			</ul>
		{:else}
			<p class="px-4 py-3 text-sm text-muted-foreground">No evidence filed on the record itself.</p>
		{/if}
	</section>

	<details class="group mt-5 rounded-lg border bg-card" data-testid="portal-details">
		<summary class="flex cursor-pointer list-none items-center justify-between px-4 py-3">
			<span class="mono-label">Every detail and fact</span>
			<span class="inline-flex items-center gap-1 text-xs text-muted-foreground"
				>{details.length} details · {facts.length} facts<ChevronDown
					class="size-3.5 transition-transform group-open:rotate-180"
					aria-hidden="true"
				/></span
			>
		</summary>
		{#if details.length || r.environments.length}
			<dl
				class="grid gap-x-4 gap-y-2 border-t border-hair px-4 py-3 text-sm sm:grid-cols-[9rem_minmax(0,1fr)]"
			>
				{#each details as d (d.key)}
					<dt class="text-muted-foreground">{label(d.key)}</dt>
					<dd class="break-words">{d.value}</dd>
				{/each}
				{#each r.environments as e, i (i)}
					<dt class="text-muted-foreground">{e.title}</dt>
					<dd class="flex flex-wrap gap-x-3">
						{#each e.links as l, j (j)}<a
								class="underline underline-offset-2"
								href={l.url}
								target="_blank"
								rel="noreferrer">{l.label}</a
							>{:else}<span class="text-muted-foreground">Runs here</span>{/each}
					</dd>
				{/each}
			</dl>
		{/if}
		{#if r.hidden}
			<p class="border-t border-hair px-4 py-2 text-xs text-muted-foreground">
				{r.hidden} value{r.hidden === 1 ? '' : 's'} left out: names of secrets and variables only, never
				what they hold.
			</p>
		{/if}
		<ul class="divide-y divide-hair border-t border-hair" data-testid="portal-facts">
			{#each facts as f, i (i)}
				<li class="px-4 py-2.5 text-sm">
					<p>
						<Ticked text={f.text[0]} />{#if f.other}<a
								class="font-medium hover:underline"
								href={portalHref(team, f.other.id)}>{f.other.title}</a
							>{/if}{f.text[1]}{#if f.yours}<span
								class="ml-2 rounded-full border border-sea/40 px-1.5 py-px text-[0.7rem] text-sea"
								>yours</span
							>{/if}
					</p>
					<div class="mt-0.5"><Receipt evidence={f.evidence} {now} /></div>
				</li>
			{:else}
				<li class="px-4 py-2.5 text-sm text-muted-foreground">No facts filed about it yet.</li>
			{/each}
		</ul>
	</details>
{/if}
