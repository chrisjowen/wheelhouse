import type { PanelProps } from '@infinitary/contracts';
import { Empty } from '@infinitary/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
	DRAFT_MAX,
	FLEETYARD,
	listFleets,
	notificationState,
	postReview,
	readFleet,
	sendToFirstMate,
	tellFleet,
	type FeedItem,
	type FleetChoice,
	type Handed,
	type Note,
	type Review,
	type Snapshot,
	type Verdict
} from './fleet';
import styles from './panel.css';
import { Setup, type Reach } from './setup';
import { ago, Feed, ForYou, Members, Reviews, Tell, type ReviewDone, type Sendable } from './views';

/**
 * The Fleet panel: a Wheelhouse fleet, in Infinitary's right rail, through the person's own
 * "Fleetyard" connection (the fleet MCP server, signed in with their Fleetyard account).
 *
 * - **Not connected yet**: the three first-run steps (setup.tsx), then the connected Feed.
 * - **Connected**: Feed, Members, For you, Reviews and Tell, with one click to send what waits
 *   on the person to their first mate, and a strip at the foot saying where Fleetyard stands.
 * - **Connection lost**: the last read, dimmed actions, and Reconnect. Only a panel that was
 *   connected says lost; the first time it says Connect.
 *
 * It reads the fleet whenever Fleetyard says something changed (`resource_changed`), after each
 * thing the person does, on Sync now, and every minute while it is open. Every write is the
 * person's own click.
 */

type Tab = 'feed' | 'members' | 'notes' | 'reviews' | 'tell';
type Toast = { text: string; undo?: () => void } | null;

const UNDO_MS = 4200;
const READ_MS = 60_000;
const clock = (at: number) => {
	const d = new Date(at);
	return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** What waits on the person, for the Feed's one-click send. */
function sendables(s: Snapshot, sent: Set<string>): Sendable[] {
	const out: Sendable[] = [];
	for (const n of s.notifications.open)
		if (n.kind !== 'fyi' && n.kind !== 'note' && !sent.has(`n:${n.id}`))
			out.push({ label: n.title, item: { notification: n.id } });
	for (const e of s.feed)
		if (e.forYou && !e.mine && !sent.has(`e:${e.cursor}`))
			out.push({ label: e.text, item: { event: e.cursor } });
	for (const r of s.reviews)
		if (!r.handed && !r.notification && !sent.has(`r:${r.pr.url}`))
			out.push({
				label: `review ${r.pr.repo} #${r.pr.number}`,
				item: { review: r.topic ?? r.pr.url }
			});
	return out;
}

const keyOf = (i: Handed) =>
	i.notification ? `n:${i.notification}` : i.event !== undefined ? `e:${i.event}` : `r:${i.review}`;

/** Fleetyard has no hand-over: the tool is not one of its actions. */
const NO_TOOL =
	/no (such )?(action|tool)|unknown (action|tool)|not one of its actions|isn't one of/i;

/** One line for the message field, naming what the person hands their first mate. */
function draftWords(fleet: string, s: Snapshot, items: Handed[]): string {
	const parts = items.map((i) => {
		if (i.notification) {
			const n = s.notifications.open.find((x) => x.id === i.notification);
			return n ? `${n.title}${n.pr ? ` (${n.pr.url})` : ''}` : `notification ${i.notification}`;
		}
		if (i.event !== undefined) {
			const e = s.feed.find((x) => x.cursor === i.event);
			return e ? `${e.text}${e.pr ? ` (${e.pr.url})` : ''}` : 'a feed line';
		}
		const r = s.reviews.find((x) => x.topic === i.review || x.pr.url === i.review);
		return r ? `review ${r.pr.url}` : `review ${i.review}`;
	});
	return `From my fleet ${fleet} on Fleetyard, please look at: ${parts.join('; ')}`.slice(
		0,
		DRAFT_MAX
	);
}

export default function Panel({ store, integrations, rail, point }: PanelProps) {
	const [snap, setSnap] = useState<Snapshot | null>(null);
	const [reach, setReach] = useState<Reach | null>(null);
	const [words, setWords] = useState<string | null>(null);
	const [fleet, setFleet] = useState<string | null>(null);
	const [connected, setConnected] = useState(false);
	const [tab, setTab] = useState<Tab>('feed');
	const [toast, setToast] = useState<Toast>(null);
	const [sent, setSent] = useState<Set<string>>(new Set());
	const [lastSent, setLastSent] = useState<string | null>(null);
	const [done, setDone] = useState<ReviewDone[]>([]);
	const [now, setNow] = useState(Date.now());
	const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const view = useRef<HTMLDivElement | null>(null);
	const atEnd = useRef(true);
	const fleetRef = useRef<string | null>(null);

	const say = useCallback((text: string, undo?: () => void) => {
		setToast({ text, undo });
		if (toastTimer.current) clearTimeout(toastTimer.current);
		toastTimer.current = setTimeout(() => setToast(null), UNDO_MS);
	}, []);

	/** Reads the fleet, or, before one is picked, whether Fleetyard answers at all. */
	const refresh = useCallback(async () => {
		const slug = fleetRef.current;
		const got = slug ? await readFleet(integrations, slug) : await listFleets(integrations);
		setNow(Date.now());
		if (got.ok) {
			setReach('ok');
			setWords(null);
			if (!Array.isArray(got.value)) {
				const s = got.value;
				setSnap(s);
				void store.set('last', JSON.parse(JSON.stringify({ ...s, feed: s.feed.slice(-120) })));
			}
			return;
		}
		setWords(got.message);
		setReach(got.waiting ? 'waiting' : got.signIn ? 'signin' : got.missing ? 'missing' : 'down');
	}, [integrations, store]);

	// What this panel kept: the fleet, whether it was ever connected, the last read, what was sent.
	useEffect(() => {
		void (async () => {
			const [f, c, last, ls, d] = await Promise.all([
				store.get('fleet'),
				store.get('connected'),
				store.get('last'),
				store.get('lastSent'),
				store.get('reviewsDone')
			]);
			if (typeof f === 'string') {
				fleetRef.current = f;
				setFleet(f);
			}
			if (c === true) setConnected(true);
			if (last && typeof last === 'object') setSnap((s) => s ?? (last as unknown as Snapshot));
			if (typeof ls === 'string') setLastSent(ls);
			if (Array.isArray(d)) setDone(d as unknown as ReviewDone[]);
			await refresh();
		})();
	}, [store, refresh]);

	// Fleetyard says when the fleet's feed or the person's notifications changed.
	useEffect(
		() => integrations.on(FLEETYARD, 'resource_changed', () => void refresh()),
		[integrations, refresh]
	);

	// Read again now and then, and while a card or a sign-in waits on the person.
	useEffect(() => {
		const t = setInterval(() => void refresh(), reach === 'ok' ? READ_MS : 10_000);
		return () => clearInterval(t);
	}, [reach, refresh]);

	// Ages move on.
	useEffect(() => {
		const t = setInterval(() => setNow(Date.now()), 30_000);
		return () => clearInterval(t);
	}, []);

	// The feed reads newest last, as a conversation does: it keeps to its end while the reader is there.
	const feedLength = snap?.feed.length ?? 0;
	useEffect(() => {
		const v = view.current;
		if (v && tab === 'feed' && atEnd.current) v.scrollTop = v.scrollHeight;
	}, [feedLength, tab, connected]);

	const live = reach === 'ok' && !!fleet;
	const mode: 'new' | 'on' | 'lost' =
		connected && fleet ? (live || reach === null ? 'on' : 'lost') : 'new';
	const off = mode !== 'on';
	const slug = snap?.fleet.slug ?? fleet ?? '';
	const notes = snap?.notifications ?? { open: [], done: [] };
	const people = snap?.people ?? [];
	const reviews = (snap?.reviews ?? []).filter((r) => !done.some((d) => d.url === r.pr.url));
	const waiting = snap ? sendables(snap, sent) : [];
	const me = snap?.me.name ?? people.find((p) => p.you)?.name ?? 'You';

	// Folded, the header says what it holds.
	const forYou =
		notes.open.filter((n) => n.kind !== 'fyi' && n.kind !== 'note').length + reviews.length;
	const online = people.filter((p) => p.online).length;
	useEffect(() => {
		if (!rail) return;
		if (mode === 'new') rail.summarize([{ text: 'not connected' }]);
		else if (mode === 'lost') rail.summarize([{ text: 'connection lost' }]);
		else
			rail.summarize([
				...(forYou ? [{ text: `${forYou} for you`, strong: true }] : []),
				{ text: `${online} online` }
			]);
	}, [rail, mode, forYou, online]);

	/**
	 * One click to the first mate: sent after a moment, so Undo can take it back. Fleetyard keeps
	 * it for the person and its change wakes the first mate through their Automation rule; a
	 * Fleetyard without that tool gets the words in the person's next message instead.
	 */
	const sendLater = (items: Handed[], words: string) => {
		const keys = items.map(keyOf);
		setSent((s) => new Set([...s, ...keys]));
		const unmark = () =>
			setSent((s) => {
				const n = new Set(s);
				for (const k of keys) n.delete(k);
				return n;
			});
		const timer = setTimeout(async () => {
			const got = await sendToFirstMate(integrations, slug, items);
			if (!got.ok) {
				unmark();
				if (!got.waiting && NO_TOOL.test(got.message) && snap) {
					if (await point.draft(draftWords(slug, snap, items)))
						say('It is in your message to your first mate: send it when you are ready.');
					else say(got.message);
				} else
					say(
						got.waiting
							? "Allow Fleetyard to send to your first mate in Infinitary's card, then send again."
							: got.message
					);
			} else {
				const stamp = `${items.length} at ${clock(Date.now())}`;
				setLastSent(stamp);
				void store.set('lastSent', stamp);
			}
			await refresh();
		}, UNDO_MS);
		say(words, () => {
			clearTimeout(timer);
			unmark();
		});
	};

	const sendAll = () => {
		if (!waiting.length) return;
		sendLater(
			waiting.map((w) => w.item),
			`Sent ${waiting.length} to your first mate.`
		);
	};
	const sendLine = (e: FeedItem) => sendLater([{ event: e.cursor }], 'Sent to your first mate.');
	const handNote = (n: Note) => sendLater([{ notification: n.id }], 'Sent to your first mate.');
	const sendReview = (r: Review) =>
		sendLater(
			[{ review: r.topic ?? r.pr.url }],
			`Sent to your first mate: review ${r.pr.repo} #${r.pr.number}`
		);

	const markRead = async (n: Note) => {
		const got = await notificationState(integrations, slug, n.id, 'dismissed');
		if (!got.ok)
			return say(got.waiting ? "Allow it in Infinitary's card, then try again." : got.message);
		say('Marked read', () => {
			void notificationState(integrations, slug, n.id, 'open').then(() => refresh());
		});
		await refresh();
	};

	const reply = async (n: Note, text: string) => {
		const got = await tellFleet(integrations, { fleet: slug, text, re: n.id });
		if (!got.ok)
			return say(
				got.waiting
					? "Allow Fleetyard to send it in Infinitary's card, then send again."
					: got.message
			);
		say(`Reply sent${n.from ? ` to ${n.from}` : ''}`);
		await refresh();
	};

	const review = async (r: Review, verdict: Verdict, text: string): Promise<boolean> => {
		const got = await postReview(integrations, r.pr, verdict, text);
		if (!got.ok) {
			say(
				got.waiting
					? "Allow posting to GitHub in Infinitary's card, then press it again."
					: got.message
			);
			return false;
		}
		const verb =
			verdict === 'APPROVE'
				? 'Approved'
				: verdict === 'REQUEST_CHANGES'
					? 'Requested changes'
					: 'Commented';
		const next = [
			{
				url: r.pr.url,
				repo: r.pr.repo,
				number: r.pr.number,
				title: r.pr.title ?? r.pr.repo,
				verb,
				at: Date.now()
			},
			...done
		].slice(0, 30);
		setDone(next);
		void store.set('reviewsDone', JSON.parse(JSON.stringify(next)));
		if (r.notification) void notificationState(integrations, slug, r.notification, 'dismissed');
		say(`${verb} ${r.pr.repo} #${r.pr.number} on GitHub`);
		return true;
	};

	const tell = async (text: string, to: string[] | 'fleet', kind: 'note' | 'question') => {
		const got = await tellFleet(integrations, { fleet: slug, text, to, kind });
		if (!got.ok) {
			say(
				got.waiting
					? "Allow Fleetyard to send it in Infinitary's card, then send again."
					: got.message
			);
			return false;
		}
		say(to === 'fleet' ? `Posted to ${slug}` : 'Sent');
		setTab('feed');
		await refresh();
		return true;
	};

	const sync = async () => {
		if (mode === 'new') {
			const el = document.querySelector('.fp-step.now');
			if (el) el.scrollIntoView({ block: 'nearest' });
			return;
		}
		if (mode === 'lost') {
			if (reach === 'signin' && (await point.openSettings('integrations'))) return;
			await refresh();
			return;
		}
		await refresh();
		say(`Synced with ${slug}`);
	};

	const pick = async (f: FleetChoice) => {
		fleetRef.current = f.slug;
		setFleet(f.slug);
		await store.set('fleet', f.slug);
		await refresh();
	};

	const finish = async () => {
		await store.set('connected', true);
		setConnected(true);
		setTab('feed');
		say(`Connected to ${snap?.fleet.name ?? slug}`);
		await refresh();
	};

	const counts: Record<Tab, { n: number | null; lit: boolean }> = {
		feed: { n: null, lit: false },
		members: { n: online, lit: false },
		notes: { n: notes.open.length, lit: notes.open.length > 0 },
		reviews: { n: reviews.length, lit: reviews.length > 0 },
		tell: { n: null, lit: false }
	};
	const TABS: [Tab, string][] = [
		['feed', 'Feed'],
		['members', 'Members'],
		['notes', 'For you'],
		['reviews', 'Reviews'],
		['tell', 'Tell']
	];
	const lastRead = snap?.at ? ago(snap.at, now) : null;
	const feed = (snap?.feed ?? []).map((e) => ({ ...e, sent: sent.has(`e:${e.cursor}`) }));
	const open = notes.open.map((n) => ({ ...n, handing: sent.has(`n:${n.id}`) }));

	return (
		<div className="fp">
			<style>{styles}</style>
			{reach === null && !snap ? (
				<div className="fp-view">
					<Empty>Reading Fleetyard</Empty>
				</div>
			) : mode === 'new' ? (
				<div className="fp-view">
					<Setup
						integrations={integrations}
						point={point}
						reach={reach ?? 'missing'}
						words={words}
						fleet={fleet}
						refresh={refresh}
						toast={say}
						onPick={pick}
						onFinish={finish}
					/>
				</div>
			) : (
				<>
					<div className="fp-tabs" role="tablist">
						{TABS.map(([id, label]) => (
							<button
								key={id}
								type="button"
								role="tab"
								className="fp-tab"
								aria-selected={tab === id}
								onClick={() => setTab(id)}
							>
								{label}
								{counts[id].n !== null ? (
									<span className={`fp-n${counts[id].lit ? 'lit' : ''}`}>{counts[id].n}</span>
								) : null}
							</button>
						))}
					</div>
					<div
						className="fp-view"
						role="tabpanel"
						ref={view}
						onScroll={(e) => {
							const v = e.currentTarget;
							atEnd.current = v.scrollHeight - v.scrollTop - v.clientHeight < 40;
						}}
					>
						{tab === 'feed' ? (
							<Feed
								items={feed}
								fleet={slug}
								now={now}
								off={off}
								waiting={waiting}
								lastSent={lastSent}
								onSendAll={sendAll}
								onSend={sendLine}
							/>
						) : null}
						{tab === 'members' ? <Members people={people} /> : null}
						{tab === 'notes' ? (
							<ForYou
								open={open}
								done={notes.done}
								now={now}
								off={off}
								onHand={handNote}
								onRead={(n) => void markRead(n)}
								onReply={(n, t) => void reply(n, t)}
							/>
						) : null}
						{tab === 'reviews' ? (
							<Reviews
								reviews={reviews.map((r) => ({
									...r,
									sent:
										r.handed ||
										sent.has(`r:${r.pr.url}`) ||
										(!!r.topic && sent.has(`r:${r.topic}`)) ||
										(!!r.notification && sent.has(`n:${r.notification}`))
								}))}
								done={done}
								integrations={integrations}
								now={now}
								off={off}
								onReview={review}
								onSend={sendReview}
							/>
						) : null}
						{tab === 'tell' ? (
							<Tell people={people} fleet={slug} me={me} off={off} onSend={tell} />
						) : null}
					</div>
				</>
			)}
			<div className={`fp-strip${mode === 'lost' ? 'lost' : mode === 'new' ? 'new' : ''}`}>
				{mode === 'new' ? (
					<>
						<span className="fp-dot accent" />
						<span>
							<b>Not connected to a fleet yet.</b> Follow the steps above; it takes about two
							minutes.
						</span>
						<button type="button" className="go" onClick={() => void sync()}>
							Connect
						</button>
					</>
				) : mode === 'lost' ? (
					<>
						<span className="fp-dot warn" />
						<span>
							<b>Connection lost.</b>{' '}
							{reach === 'signin'
								? 'Fleetyard needs you to sign in again, in Settings → Integrations.'
								: 'Fleetyard cannot be reached.'}{' '}
							Showing <span className="mono">{slug}</span> as of the last read
							{lastRead ? (
								<>
									, <span className="mono">{lastRead}</span> ago
								</>
							) : null}
							. Actions wait until it is back.
						</span>
						<button type="button" className="go" onClick={() => void sync()}>
							{reach === 'signin' ? 'Sign in again' : 'Reconnect'}
						</button>
					</>
				) : (
					<>
						<span className={`fp-dot ${snap?.problems.length ? 'warn' : 'ok'}`} />
						<span>
							Fleetyard: fleet <span className="mono">{slug}</span>
							{snap?.me.name ? <> as {snap.me.name}</> : null} · read{' '}
							<span className="mono">{lastRead ?? 'not yet'}</span>
							{lastRead && lastRead !== 'now' ? ' ago' : ''} · reviews post to GitHub as you
							{snap?.problems.length ? <> · {snap.problems[0]}</> : null}
						</span>
						<button type="button" onClick={() => void sync()}>
							Sync now
						</button>
					</>
				)}
			</div>
			{toast ? (
				<div className="fp-toast" role="status">
					<span>{toast.text}</span>
					{toast.undo ? (
						<button
							type="button"
							onClick={() => {
								toast.undo?.();
								setToast(null);
							}}
						>
							Undo
						</button>
					) : null}
				</div>
			) : null}
		</div>
	);
}
