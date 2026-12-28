<script lang="ts">
	import '../app.css';
	import { onMount, untrack } from 'svelte';
	import { afterNavigate, goto, invalidateAll, onNavigate, replaceState } from '$app/navigation';
	import { page, updated } from '$app/state';
	import { currentCrew, live } from '$lib/client/live.svelte';
	import { inbox } from '$lib/client/inbox.svelte';
	import { setMateNames } from '$lib/client/matenames.svelte';
	import type { MateNames } from '$lib/matenames';
	import { inboxSignal } from '$lib/inbox';
	import { addressRewrites, rewriteLinks, translateLinks } from '$lib/client/addresses.svelte';
	import type { RemoteView } from '$lib/cloud';
	import type { HostedView } from '$lib/hosted';
	import { slots } from '$lib/client/slots.svelte';
	import { navPageHref, slotKey, type SlotKey } from '$lib/plugins/keys';
	import type { SlotView } from '$lib/plugins/types';
	import { mainSections } from '$lib/nav';
	import { reducedMotion } from '$lib/motion';
	import { followTheme, readTheme, theme, toggleTheme } from '$lib/client/theme.svelte';
	import { startBeacon } from '$lib/client/beacon';
	import { remoteSession } from '$lib/client/remote-session.svelte';
	import { install } from '$lib/client/install.svelte';
	import { refreshWorker, watchForUpdates } from '$lib/client/appupdate';
	import Header from '$lib/components/wh/Header.svelte';
	import Sidebar from '$lib/components/wh/Sidebar.svelte';
	import Notices from '$lib/components/wh/Notices.svelte';
	import RemoteSessionNotice from '$lib/components/wh/RemoteSessionNotice.svelte';
	import UpdateNotice from '$lib/components/wh/UpdateNotice.svelte';
	import TaskLinks from '$lib/components/wh/TaskLinks.svelte';
	import NotificationsSheet from '$lib/components/wh/bell/NotificationsSheet.svelte';
	import UndoToast from '$lib/components/wh/UndoToast.svelte';
	import FleetFeedbackSheet from '$lib/components/wh/fleet/FleetFeedbackSheet.svelte';
	import { fleetFeedbackOn } from '$lib/client/fleetfeedback.svelte';
	import LiveView from '$lib/components/firstmate/live/LiveView.svelte';
	import { calls } from '$lib/client/calls.svelte';
	import { liveCall } from '$lib/client/livecall.svelte';
	import { reviewReturn } from '$lib/client/livereview.svelte';
	import * as Tooltip from '$lib/components/ui/tooltip';
	import { SIMPLE_PATH } from '$lib/phone';
	import PasskeyDialog from '$lib/components/wh/PasskeyDialog.svelte';

	let { children } = $props();
	// The home page (Firstmate's chat and the task rail), the Crew page and a project's tab page
	// (such as the Chart) fill the viewport exactly: the page never scrolls. On phones it keeps
	// clear of the home bar.
	const fixed = $derived(
		page.url.pathname === '/' ||
			page.url.pathname === '/crew' ||
			page.route.id === '/projects/[id]/[plugin]/[tab]'
	);
	// Wheelhouse on a TV (lib/tv.ts) draws its own screen and reads only its own API.
	const tv = $derived(page.url.pathname === '/tv' || page.url.pathname.startsWith('/tv/'));
	// The simple phone view (lib/phone.ts) draws its own screens and keeps the TV's stream.
	const simple = $derived(page.url.pathname === SIMPLE_PATH);
	// The setup wizard (and its page for a browser elsewhere), a live review's panel (framed on the
	// page under review) and the TV stand alone.
	const bare = $derived(
		page.url.pathname === '/setup' ||
			page.url.pathname.startsWith('/setup/') ||
			page.url.pathname.startsWith('/live-review/') ||
			tv ||
			simple
	);

	// Fleet plugin entries: menu pages (nav.page) after the built-in sections, and the
	// header's small indicators. No page waits on them: the layout takes them from a page
	// that loaded them, else fetches them.
	const pageSlots = $derived(page.data.slots as Record<SlotKey, SlotView> | undefined);
	const fleetSlotsAt = $derived(
		pageSlots?.[slotKey.fleet] ? ((page.data.slotsAt as number | undefined) ?? 0) : 0
	);
	const fleetEntries = $derived(
		slots.entries(slotKey.fleet, pageSlots, fleetSlotsAt).filter((e) => e.content.available)
	);
	$effect(() => {
		void live.revision;
		if (!page.data.fleetReview && !tv && !simple) slots.refresh(slotKey.fleet, fleetSlotsAt);
	});
	const sections = $derived(
		mainSections(
			page.url.pathname,
			fleetEntries
				.filter((e) => e.slot === 'nav.page')
				.map((e) => ({ href: navPageHref(e), label: e.title, icon: e.icon, badge: e.badge })),
			currentCrew()?.discussions.length ?? 0,
			page.data.fleetJoined === true,
			(page.data.navSections as string[] | undefined) ?? []
		)
	);
	const indicators = $derived(fleetEntries.filter((e) => e.slot === 'header.indicator'));
	// Questions waiting for an answer, without the ones asked about later in this browser.
	const decisionsOpen = $derived(inbox.open(live.now));

	// The inbox follows the fleet and the messages: a closed question leaves, an answer shows as sent.
	// It re-reads only when what it is built from changed, and only in a tab that is showing.
	$effect(() => inbox.seed(page.data.inbox));
	// Second mates' display names, shown wherever a second mate is; set before the first render too.
	setMateNames(page.data.mateNames as MateNames | undefined);
	$effect(() => setMateNames(page.data.mateNames as MateNames | undefined));
	const inboxSources = $derived(inboxSignal(live.fleet, live.messages));
	// Addresses on Wheelhouse's computer open where a plugin's address rewrite says, while it is on.
	$effect(() => {
		addressRewrites.to = (page.data.addressRewrites as string[] | undefined)?.[0] ?? null;
		// Through Wheelhouse Cloud they open on the relay's host for their port instead.
		addressRewrites.remote = (page.data.remote as RemoteView | null | undefined) ?? null;
		// In a hosted dev environment (Gitpod, Codespaces, a configured pattern) at its public URL for their port.
		addressRewrites.hosted = (page.data.hosted as HostedView | null | undefined) ?? null;
	});
	$effect(() => {
		void inboxSources;
		inbox.changed();
	});
	// A call the captain saw that leaves without their answer stays, cleared, until put away.
	$effect(() => {
		const view = inbox.value;
		untrack(() => calls.track(view));
	});

	// Live mode replaces the app with its own quiet screen (LiveView), on every page but the setup
	// wizard and a live review's panel, while a call is up. `?live=1` opens a link in it, starting a
	// call (voice off, so no click is needed). Only once the router has started: replaceState before
	// then throws.
	let routed = $state(false);
	afterNavigate(() => (routed = true));
	$effect(() => {
		if (!routed || page.url.searchParams.get('live') !== '1') return;
		const url = new URL(page.url);
		url.searchParams.delete('live');
		replaceState(url, page.state);
		untrack(() => void liveCall.start((page.data.sessionToken as string) ?? ''));
	});
	const livemode = $derived(liveCall.shown && !bare);

	// A live review opened from this tab has sent its result to Firstmate: on to the chat, where
	// its card is, as Live mode does when a call ends with its briefing.
	$effect(() => {
		const messages = live.messages?.messages;
		if (!messages || bare) return;
		const here = page.url.pathname;
		if (untrack(() => reviewReturn(messages, here)) && here !== '/') void goto('/');
	});

	// Soundings (experimental): this page's trouble goes to the Health page, from when it is turned on.
	$effect(() => {
		if (
			(page.data.features as { soundings?: boolean } | undefined)?.soundings &&
			!page.data.fleetReview &&
			!tv
		)
			startBeacon(() => page.data.sessionToken as string | undefined);
	});

	// Through Wheelhouse Cloud, a lost stream may mean the remote session ended or the machine is offline;
	// a tab that only follows the leader's stream hears of it here.
	$effect(() => {
		if (live.connection === 'lost') void remoteSession.check();
	});

	onMount(() => {
		// A fleet member's live review panel (lib/fleetreview.ts) reaches only its review: none of this.
		// Nor of the TV, which keeps its own stream (lib/client/tv.svelte.ts).
		if (page.data.fleetReview || tv) return;
		const unremote = remoteSession.start(page.data.relayed === true);
		readTheme();
		// Following the device's dark mode while nothing is chosen, and a choice made in another tab.
		const unfollow = followTheme();
		const uninstall = install.listen();
		// A page left open (a phone's) learns of a new build when it comes back; UpdateNotice offers the reload.
		const updates = watchForUpdates({ check: () => updated.check(), refreshWorker });
		// The simple phone view keeps the TV's stream (lib/client/tv.svelte.ts), not the app's.
		if (simple)
			return () => {
				unremote();
				unfollow();
				uninstall();
				updates.stop();
			};
		inbox.load();
		calls.load();
		// Wheelhouse restarted its server: reload every page's data and the new session token, and
		// ask whether it was updated, since this page still runs the build it loaded.
		const unwatch = live.onRestart(() => {
			void invalidateAll();
			updates.now();
		});
		const disconnect = live.connect();
		const unrewrite = rewriteLinks(document);
		// Seen through Wheelhouse Cloud (or a hosted environment), links show where they open, marked.
		const untranslate = translateLinks(document);
		const shown = () => {
			if (!document.hidden) inbox.visible();
		};
		document.addEventListener('visibilitychange', shown);
		return () => {
			unremote();
			unfollow();
			uninstall();
			updates.stop();
			unwatch();
			disconnect();
			unrewrite();
			untranslate();
			document.removeEventListener('visibilitychange', shown);
		};
	});

	// Between pages, the page body cross-fades and settles while the header and menu stay put
	// (app.css). Only a change of page: a new tab or filter in the same page swaps at once.
	onNavigate((nav) => {
		if (!document.startViewTransition || reducedMotion()) return;
		if (!nav.from || !nav.to || nav.from.url.pathname === nav.to.url.pathname) return;
		const root = document.documentElement;
		return new Promise((resolve) => {
			root.dataset.pageChange = '';
			const t = document.startViewTransition(async () => {
				resolve();
				await nav.complete;
			});
			void t.finished.finally(() => delete root.dataset.pageChange);
		});
	});
	/** The home page's chat, whose own bar is a phone's only bar at the top. */
	const phoneChat = $derived(page.url.pathname === '/');
</script>

<svelte:head><title>Wheelhouse</title></svelte:head>

<Tooltip.Provider delayDuration={200}>
	{#if bare}
		<!-- The setup wizard (no Firstmate yet for the header and menu to show) and a live review's panel stand alone. -->
		{@render children()}
	{:else if livemode}
		<div class="flex h-dvh flex-col overflow-hidden" data-live-mode>
			<RemoteSessionNotice />
			<UpdateNotice />
			<LiveView />
		</div>
		<TaskLinks />
	{:else}
		<div
			class={fixed
				? 'flex h-dvh flex-col overflow-hidden max-md:pb-[env(safe-area-inset-bottom,0px)]'
				: 'contents'}
		>
			<!-- A phone's chat page leaves the header out: the chat's own bar has the menu button (and picks the lane). -->
			<div class={phoneChat ? 'contents max-md:hidden' : 'contents'}>
				<Header
					dark={theme.dark}
					onToggleTheme={toggleTheme}
					atRisk={page.data.atRisk ?? null}
					{indicators}
					{sections}
					{decisionsOpen}
				/>
			</div>
			<RemoteSessionNotice />
			<UpdateNotice />
			<Notices />
			<div class="flex {fixed ? 'min-h-0 flex-1' : ''}">
				<Sidebar {sections} {decisionsOpen} fill={fixed} />
				<div
					class="wh-page min-w-0 flex-1 {fixed
						? 'flex min-h-0 flex-col'
						: 'max-md:pb-[env(safe-area-inset-bottom,0px)]'}"
				>
					{@render children()}
				</div>
			</div>
		</div>
		<NotificationsSheet />
		<!-- What was just closed or dismissed, with Undo. -->
		<UndoToast />
		<!-- Request feedback from fleet, from any live preview's Review ▾ (lib/fleetreview.ts). -->
		{#if fleetFeedbackOn(page.data)}<FleetFeedbackSheet />{/if}
		<!-- A link to a task's page focuses the home page on the task. -->
		<TaskLinks />
		<!-- A vault change through Wheelhouse Cloud asks for the captain's passkey (lib/stepup.ts). -->
		<PasskeyDialog />
	{/if}
</Tooltip.Provider>
