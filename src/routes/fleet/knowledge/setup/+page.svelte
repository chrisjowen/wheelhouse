<script lang="ts">
	import { Check, Info, Lock, MessageSquare, Minus } from '@lucide/svelte';
	import { goto, invalidate, invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { knowledgeChange } from '$lib/client/fleet';
	import type { FleetFeatureView } from '$lib/fleet';
	import {
		KNOWLEDGE_SCOPES,
		mayFile,
		SETUP_STEPS,
		SETUP_TITLES,
		surveyDraft,
		type KnowledgeHabits,
		type KnowledgeSetupStep,
		type KnowledgeSetupView
	} from '$lib/knowledge';
	import StepRail from '$lib/components/wh/knowledge/StepRail.svelte';

	/**
	 * Fleet → Knowledge → Set up: five steps to get a team's knowledge working on this
	 * ship. The team it works for; what its crews may do there (the gateway decides, so
	 * this only shows it, and how to ask); the projects it learns from; what Wheelhouse
	 * tells Firstmate and its crews to do with it; and a first survey, drafted in
	 * Firstmate's chat for the captain to send.
	 */
	let { data } = $props();
	const setup = $derived(data.knowledge as KnowledgeSetupView | null);
	const step = $derived(data.step as KnowledgeSetupStep);
	const projects = $derived(
		data.projects as { id: string; name: string; description: string | null }[]
	);
	const filingOff = $derived(data.filingOff as FleetFeatureView | null);
	const fleetName = $derived(
		(data.membership as { fleet?: { name?: string } | null } | null)?.fleet?.name ?? null
	);

	const index = $derived(SETUP_STEPS.indexOf(step));
	const prev = $derived(index > 0 ? SETUP_STEPS[index - 1] : null);
	const nextStep = $derived(index < SETUP_STEPS.length - 1 ? SETUP_STEPS[index + 1] : null);
	const team = $derived(setup?.team ?? null);
	const filing = $derived(mayFile(team));
	const stepState = $derived(setup?.steps.find((s) => s.step === step) ?? null);
	const gatewayTeams = $derived(
		setup?.view.gateway ? new URL('/teams', setup.view.gateway).toString() : null
	);

	let busy = $state(false);
	let error = $state('');

	// The choices on this page, from what is saved, until the captain saves them.
	let worksFor = $state('');
	let sources = $state<string[]>([]);
	let habits = $state<KnowledgeHabits>({ search: true, file: true, report: true });
	$effect.pre(() => {
		worksFor = team?.slug ?? '';
		sources = setup?.prefs.sources ?? projects.map((p) => p.id);
		habits = { ...(setup?.prefs.habits ?? { search: true, file: true, report: true }) };
	});

	const habitRows: { key: keyof KnowledgeHabits; title: string; d: string }[] = $derived([
		{
			key: 'search',
			title: 'Search before work',
			d: 'Firstmate checks the team’s knowledge when it plans a task, and crews search it before reading code.'
		},
		{
			key: 'file',
			title: 'File after work',
			d: filing
				? 'Each crew files what it learned, with evidence, before it reports done.'
				: 'Each crew files what it learned, once the team lets crews file.'
		},
		{
			key: 'report',
			title: 'Say what it used',
			d: 'Reports end with the facts that helped and the ones filed, so you can see the value.'
		}
	]);

	const chosen = $derived(projects.filter((p) => sources.includes(p.id)));
	const draft = $derived(team && chosen.length ? surveyDraft(team, chosen) : '');
	const askFiling = $derived(
		`Could crews file what they learn into ${team?.name ?? 'our team'}’s knowledge${fleetName ? ` in ${fleetName}` : ''}? Right now they may only search and read it.`
	);

	async function save(change: Record<string, unknown>, then: string | null = nextStep) {
		busy = true;
		error = '';
		const r = await knowledgeChange(page.data.sessionToken as string, change);
		busy = false;
		if (!r.ok) {
			error = r.error;
			return false;
		}
		// Another team reaches the header's chip too, which the root layout reads.
		await ('worksFor' in change ? invalidateAll() : invalidate('wh:knowledge'));
		if (then) await goto(then.startsWith('/') ? then : `/fleet/knowledge/setup?step=${then}`);
		return true;
	}

	function toggle(id: string) {
		sources = sources.includes(id) ? sources.filter((s) => s !== id) : [...sources, id];
	}

	async function survey() {
		if (await save({ surveyed: true }, null)) await goto(`/?draft=${encodeURIComponent(draft)}`);
	}
</script>

<svelte:head><title>Set up · Knowledge · Fleet · Wheelhouse</title></svelte:head>

<p class="mono-label">
	<a class="hover:underline" href="/fleet/knowledge">Fleet · Knowledge</a> · Set up
</p>
<h1 class="mt-2 text-[2.1rem] leading-tight" data-testid="setup-title">
	{#if step === 'team'}Which team does this ship <em class="text-gold">work for?</em>
	{:else if step === 'access'}What may crews <em class="text-gold">do</em> with it?
	{:else if step === 'sources'}What should it <em class="text-gold">learn from?</em>
	{:else if step === 'habits'}How should crews <em class="text-gold">use it?</em>
	{:else}The first <em class="text-gold">survey</em>{/if}
</h1>
<p class="mt-1 max-w-prose text-sm text-muted-foreground">
	{#if step === 'team'}
		Crews search every team you’re on. What they learn is filed to one team: the one this ship works
		for.
	{:else if step === 'access'}
		For {team?.name ?? 'your team'}. Owners and admins decide this for the whole team on your
		gateway, which checks every call; this page shows what it says.
	{:else if step === 'sources'}
		Pick the projects {team?.name ?? 'the team'}’s knowledge should learn from. A crew reads each
		and files what it finds. Nothing is written to the repositories.
	{:else if step === 'habits'}
		Wheelhouse adds these to the material it installs for Firstmate and its crews, so every brief
		carries them.
	{:else}
		Firstmate sends a crew to each project. Facts appear in the team’s knowledge as they are filed;
		you can keep working.
	{/if}
</p>

{#if setup}
	<StepRail steps={setup.steps} current={step} />

	<div class="mt-6 grid items-start gap-7 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
		<div class="min-w-0">
			{#if stepState?.state === 'blocked'}
				<div
					class="mb-4 flex items-start gap-3 rounded-lg border border-dashed bg-card px-4 py-3 text-sm"
					data-testid="setup-blocked"
				>
					<Lock class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
					<span>{stepState.detail}</span>
				</div>
			{/if}

			{#if step === 'team'}
				{#if setup.view.teams.length}
					<fieldset class="grid gap-3" data-testid="setup-teams">
						<legend class="sr-only">The team this ship works for</legend>
						{#each setup.view.teams as t (t.slug)}
							<label
								class={[
									'flex cursor-pointer items-start gap-3.5 rounded-lg border bg-card px-4 py-3.5',
									worksFor === t.slug ? 'border-gold/60 bg-gold/8' : 'hover:border-foreground/25'
								]}
							>
								<input
									type="radio"
									name="works-for"
									class="mt-1 accent-[var(--color-gold)]"
									value={t.slug}
									bind:group={worksFor}
								/>
								<span class="min-w-0 flex-1">
									<span class="block font-medium">{t.name}</span>
									<span class="block text-xs text-muted-foreground"
										>{t.role} · {mayFile(t) ? 'crews search and file' : 'crews search and read'} ·
										<code class="font-mono">{t.server}</code></span
									>
								</span>
							</label>
						{/each}
					</fieldset>
				{:else}
					<p class="text-sm text-muted-foreground">This ship reaches no team’s knowledge yet.</p>
				{/if}
				<p class="mt-4 text-sm text-muted-foreground">
					Make a new team, or join one with an invite link, on your gateway{#if gatewayTeams}: <a
							class="text-gold hover:underline"
							href={gatewayTeams}
							target="_blank"
							rel="noreferrer">its Teams page ↗</a
						>{/if}. A team you join shows here once this ship hears of it.
				</p>
			{:else if step === 'access'}
				{#if team}
					<ul class="divide-y divide-hair rounded-lg border bg-card" data-testid="setup-scopes">
						{#each KNOWLEDGE_SCOPES as s (s.scope)}
							{@const may = team.scopes.includes(s.scope)}
							<li class="flex items-center gap-3 px-4 py-3">
								<div class="min-w-0 flex-1">
									<p class={may ? 'font-medium' : 'text-muted-foreground'}>{s.label}</p>
									<p class="font-mono text-[0.7rem] text-muted-foreground">{s.tools}</p>
								</div>
								{#if may}<span
										class="inline-flex items-center gap-1 rounded-full border border-success/35 bg-success/10 px-2.5 py-0.5 text-xs text-success"
										><Check class="size-3" aria-hidden="true" />On</span
									>{:else}<span
										class="inline-flex items-center gap-1 rounded-full border border-hair px-2.5 py-0.5 text-xs text-muted-foreground"
										><Minus class="size-3" aria-hidden="true" />Off</span
									>{/if}
							</li>
						{/each}
					</ul>
					{#if !filing}
						<div
							class="mt-4 flex items-start gap-3 rounded-lg border bg-card px-4 py-3 text-sm"
							data-testid="setup-filing-off"
						>
							<Lock class="mt-0.5 size-4 shrink-0 text-gold" aria-hidden="true" />
							<div>
								<p>
									<span class="font-medium">Crews can’t file into it yet.</span>
									{filingOff?.note ??
										'The team’s gateway has not switched filing on for this team.'}
								</p>
								{#if filingOff?.why}<blockquote
										class="mt-2 border-l-2 border-gold pl-3 text-sm italic"
									>
										“{filingOff.why}”
									</blockquote>{/if}
								<a
									class="mt-3 inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-muted"
									href={`/?draft=${encodeURIComponent(askFiling)}`}
									data-testid="setup-ask-filing"
									><MessageSquare class="size-4" aria-hidden="true" />Ask about it</a
								>
							</div>
						</div>
					{/if}
				{/if}
			{:else if step === 'sources'}
				{#if projects.length}
					<ul class="divide-y divide-hair rounded-lg border bg-card" data-testid="setup-sources">
						{#each projects as p (p.id)}
							<li>
								<label class="flex cursor-pointer items-start gap-3 px-4 py-3">
									<input
										type="checkbox"
										class="mt-1 accent-[var(--color-gold)]"
										checked={sources.includes(p.id)}
										onchange={() => toggle(p.id)}
									/>
									<span class="min-w-0 flex-1">
										<span class="block font-medium">{p.name}</span>
										{#if p.description}<span class="block truncate text-xs text-muted-foreground"
												>{p.description}</span
											>{/if}
									</span>
								</label>
							</li>
						{/each}
					</ul>
				{:else}
					<p class="text-sm text-muted-foreground">
						Firstmate has no registered projects yet. Add one in Harbour, then come back.
					</p>
				{/if}
			{:else if step === 'habits'}
				<ul class="divide-y divide-hair rounded-lg border bg-card" data-testid="setup-habits">
					{#each habitRows as h (h.key)}
						<li>
							<label class="flex cursor-pointer items-start gap-3 px-4 py-3">
								<input
									type="checkbox"
									class="mt-1 accent-[var(--color-gold)]"
									bind:checked={habits[h.key]}
								/>
								<span class="min-w-0 flex-1">
									<span class="block font-medium">{h.title}</span>
									<span class="block text-xs text-muted-foreground">{h.d}</span>
								</span>
							</label>
						</li>
					{/each}
				</ul>
				<p class="mt-3 text-xs text-muted-foreground">
					Only Claude Code sessions reach the team’s knowledge today; other agents skip these lines.
				</p>
			{:else}
				{#if chosen.length}
					<ul class="divide-y divide-hair rounded-lg border bg-card" data-testid="setup-survey">
						{#each chosen as p (p.id)}
							<li class="flex items-center gap-3 px-4 py-3 text-sm">
								<span class="min-w-0 flex-1 font-medium">{p.name}</span>
								<span class="text-xs text-muted-foreground">one crew</span>
							</li>
						{/each}
					</ul>
				{:else}
					<p class="text-sm text-muted-foreground">
						Pick the projects to learn from first (<a
							class="text-gold hover:underline"
							href="/fleet/knowledge/setup?step=sources">What to learn from</a
						>).
					</p>
				{/if}
				{#if setup.prefs.surveyedAt}
					<p class="mt-3 text-xs text-muted-foreground" data-testid="setup-surveyed">
						Asked of Firstmate already. Facts show on the team’s dev portal as crews file them.
					</p>
				{/if}
			{/if}

			{#if error}<p class="mt-4 text-sm text-danger" role="alert">{error}</p>{/if}

			<div class="mt-7 flex flex-wrap items-center gap-3 border-t border-hair pt-5">
				{#if prev}<a
						class="rounded-md border px-3.5 py-2 text-sm hover:bg-muted"
						href="/fleet/knowledge/setup?step={prev}">← {SETUP_TITLES[prev]}</a
					>{:else}<a
						class="rounded-md border px-3.5 py-2 text-sm hover:bg-muted"
						href="/fleet/knowledge">Later</a
					>{/if}
				<span class="flex-1"></span>
				{#if step === 'team'}
					<button
						class="rounded-md bg-gold px-3.5 py-2 text-sm font-semibold text-background hover:opacity-90 disabled:opacity-50"
						disabled={busy || !worksFor}
						onclick={() => save({ worksFor })}
						data-testid="setup-save">Continue →</button
					>
				{:else if step === 'sources'}
					{#if projects.length}
						<button
							class="rounded-md bg-gold px-3.5 py-2 text-sm font-semibold text-background hover:opacity-90 disabled:opacity-50"
							disabled={busy}
							onclick={() => save({ sources })}
							data-testid="setup-save">Continue →</button
						>
					{:else}
						<a
							class="rounded-md border px-3.5 py-2 text-sm hover:bg-muted"
							href="/fleet/knowledge/setup?step={nextStep}"
							data-testid="setup-next">Skip for now →</a
						>
					{/if}
				{:else if step === 'habits'}
					<button
						class="rounded-md bg-gold px-3.5 py-2 text-sm font-semibold text-background hover:opacity-90 disabled:opacity-50"
						disabled={busy}
						onclick={() => save({ habits })}
						data-testid="setup-save">Save and continue →</button
					>
				{:else if step === 'survey'}
					<a class="rounded-md border px-3.5 py-2 text-sm hover:bg-muted" href="/fleet/knowledge"
						>Done for now</a
					>
					<button
						class="rounded-md bg-gold px-3.5 py-2 text-sm font-semibold text-background hover:opacity-90 disabled:opacity-50"
						disabled={busy || !filing || !draft}
						onclick={survey}
						data-testid="setup-survey-start">Ask Firstmate to run it</button
					>
				{:else}
					<a
						class="rounded-md bg-gold px-3.5 py-2 text-sm font-semibold text-background hover:opacity-90"
						href="/fleet/knowledge/setup?step={nextStep}"
						data-testid="setup-next">Continue →</a
					>
				{/if}
			</div>
		</div>

		<aside class="min-w-0">
			<div class="flex items-start gap-3 rounded-lg border bg-card px-4 py-3.5 text-sm">
				<Info class="mt-0.5 size-4 shrink-0 text-gold" aria-hidden="true" />
				{#if step === 'team'}
					<p>
						<span class="font-medium">Fleet, team, knowledge.</span> Your <em>fleet</em> is your
						account on the gateway and its ships. A <em>team</em> is people who share systems. Each
						team has one <em>knowledge base</em> (a Docket): its services, APIs, repositories and how
						they connect, each fact with its evidence.
					</p>
				{:else if step === 'access'}
					<p>
						<span class="font-medium">Read</span> lets crews answer “which service owns sign-in?”
						from the team’s record. <span class="font-medium">File</span> lets a crew that traced a flow
						file it, citing the files it read. Secret values are never filed: only their names.
					</p>
				{:else if step === 'sources'}
					<p>
						<span class="font-medium">What a survey files.</span> For each project: the services it runs,
						their APIs, pipelines and environments, what it calls and who owns it. Each fact points at
						the file it came from.
					</p>
				{:else if step === 'habits'}
					<p>
						<span class="font-medium">In every brief.</span> “This ship works for {team?.name ??
							'your team'}. Before reading code, search
						<code class="font-mono text-xs">{team?.server ?? 'docket-<team>'}</code>. Before
						reporting done, file what you learned, with evidence. End with what you used and filed.”
						Changes reach Firstmate within a minute.
					</p>
				{:else}
					<p>
						<span class="font-medium">You send it.</span> This drafts the request in Firstmate’s
						chat; nothing runs until you send it there. {filing
							? ''
							: 'It needs crews to be able to file, which the team has not switched on yet.'}
					</p>
				{/if}
			</div>
		</aside>
	</div>
{/if}
