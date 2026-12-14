import type { PanelProps } from '@infinitary/contracts';
import { Empty } from '@infinitary/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
	BRIDGE,
	call,
	postReview,
	readAll,
	type FeedItem,
	type Note,
	type Review,
	type Status,
	type Verdict
} from './bridge';
import styles from './panel.css';
import { Setup, type Reach } from './setup';
import { ago, Feed, ForYou, Members, Reviews, Tell, type ReviewDone, type Sendable } from './views';

/**
 * The Fleet panel: a Wheelhouse fleet, in Infinitary's right rail, through the Fleet bridge.
 *
 * - **Not connected yet**: the four first-run steps (setup.tsx), then the connected Feed.
 * - **Connected**: Feed, Members, For you, Reviews and Tell, with one click to send what waits
 *   on the person to their first mate, and a strip at the foot saying where the bridge stands.
 * - **Connection lost**: the last sync, dimmed actions, and Reconnect. Only a panel that was
 *   connected says lost; the first time it says Connect.
 *
 * It reads the bridge in one call (`bridge_status` with everything it draws), again whenever the
 * bridge says something changed (`resource_changed`), after each thing the person does, and on
 * Sync now. Every write is the person's own click.
 */

type Tab = 'feed' | 'members' | 'notes' | 'reviews' | 'tell';
type Toast = { text: string; undo?: () => void } | null;

const UNDO_MS = 4200;
const clock = (at: number) => {
	const d = new Date(at);
	return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** What waits on the person, for the Feed's one-click send. */
function sendables(s: Status, sent: Set<string>): Sendable[] {
	const out: Sendable[] = [];
	for (const n of s.notifications?.open ?? [])
		if (n.kind !== 'fyi' && n.kind !== 'note' && !n.handing && !sent.has(`n:${n.id}`))
			out.push({ label: n.title, item: { notification: n.id } });
	for (const e of s.feed?.items ?? [])
		if (e.forYou && !e.mine && !e.sent && !sent.has(`e:${e.cursor}`))
			out.push({ label: e.text, item: { event: e.cursor } });
	for (const r of s.reviews ?? [])
		if (!r.sent && !r.notification && !sent.has(`r:${r.pr.url}`))
			out.push({
				label: `review ${r.pr.repo} #${r.pr.number}`,
				item: { review: r.topic ?? r.pr.url }
			});
	return out;
}

const keyOf = (i: Sendable['item']) =>
	i.notification ? `n:${i.notification}` : i.event !== undefined ? `e:${i.event}` : `r:${i.review}`;

export default function Panel({ store, integrations, rail }: PanelProps) {
	const [status, setStatus] = useState<Status | null>(null);
	const [reach, setReach] = useState<Reach | null>(null);
	const [waitingWords, setWaitingWords] = useState<string | null>(null);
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

	const say = useCallback((text: string, undo?: () => void) => {
		setToast({ text, undo });
		if (toastTimer.current) clearTimeout(toastTimer.current);
		toastTimer.current = setTimeout(() => setToast(null), UNDO_MS);
	}, []);

	const refresh = useCallback(async () => {
		const got = await readAll(integrations);
		setNow(Date.now());
		if (got.ok && got.value.running) {
			setReach('running');
			setStatus(got.value);
			setWaitingWords(null);
			const feed = got.value.feed
				? { ...got.value.feed, items: got.value.feed.items.slice(-120) }
				: undefined;
			void store.set('last', JSON.parse(JSON.stringify({ ...got.value, feed })));
			return;
		}
		if (got.ok) setReach('stopped');
		else if (got.waiting) {
			setReach('waiting');
			setWaitingWords(got.message);
		} else setReach(got.missing ? 'missing' : 'stopped');
	}, [integrations, store]);

	// What this panel kept: whether it was ever connected, the last sync, what was sent and reviewed.
	useEffect(() => {
		void (async () => {
			const [c, last, ls, d] = await Promise.all([
				store.get('connected'),
				store.get('last'),
				store.get('lastSent'),
				store.get('reviewsDone')
			]);
			if (c === true) setConnected(true);
			if (last && typeof last === 'object') setStatus((s) => s ?? (last as unknown as Status));
			if (typeof ls === 'string') setLastSent(ls);
			if (Array.isArray(d)) setDone(d as unknown as ReviewDone[]);
			await refresh();
		})();
	}, [store, refresh]);

	// The bridge says when what it shows changed.
	useEffect(
		() => integrations.on('Fleet bridge', 'resource_changed', () => void refresh()),
		[integrations, refresh]
	);

	// While a pairing waits on the person's approval, look again every few seconds.
	const pairing = !!status?.pairing && reach === 'running';
	useEffect(() => {
		if (!pairing) return;
		const t = setInterval(() => void refresh(), 3000);
		return () => clearInterval(t);
	}, [pairing, refresh]);

	// A read waiting on the person's card in Infinitary runs once they allow it: look again now and then.
	useEffect(() => {
		if (reach !== 'waiting') return;
		const t = setInterval(() => void refresh(), 10_000);
		return () => clearInterval(t);
	}, [reach, refresh]);

	// Ages move on.
	useEffect(() => {
		const t = setInterval(() => setNow(Date.now()), 30_000);
		return () => clearInterval(t);
	}, []);

	// The feed reads newest last, as a conversation does: it keeps to its end while the reader is there.
	const feedLength = status?.feed?.items.length ?? 0;
	useEffect(() => {
		const v = view.current;
		if (v && tab === 'feed' && atEnd.current) v.scrollTop = v.scrollHeight;
	}, [feedLength, tab, connected]);

	const live = reach === 'running' && !!status?.paired && !!status?.fleet;
	const mode: 'new' | 'on' | 'lost' = connected ? (live || reach === null ? 'on' : 'lost') : 'new';
	const off = mode !== 'on';
	const fleet = status?.fleet?.slug ?? '';
	const notes = status?.notifications ?? { open: [], done: [] };
	const people = status?.people?.people ?? [];
	const reviews = (status?.reviews ?? []).filter((r) => !done.some((d) => d.url === r.pr.url));
	const waiting = status ? sendables(status, sent) : [];
	const me = people.find((p) => p.you)?.name ?? status?.paired?.user ?? 'You';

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

	/** One click to the first mate: sent after a moment, so Undo can take it back. */
	const sendLater = (items: Sendable['item'][], words: string) => {
		const keys = items.map(keyOf);
		setSent((s) => new Set([...s, ...keys]));
		const unmark = () =>
			setSent((s) => {
				const n = new Set(s);
				for (const k of keys) n.delete(k);
				return n;
			});
		const timer = setTimeout(async () => {
			const got = await call<{ results: { ok: boolean; listening?: number; message?: string }[] }>(
				integrations,
				BRIDGE,
				'send_to_first_mate',
				{ items }
			);
			if (!got.ok) {
				unmark();
				say(
					got.waiting
						? "Allow the bridge to send to your first mate in Infinitary's card, then send again."
						: got.message
				);
			} else {
				const failed = got.value.results.filter((r) => !r.ok);
				if (failed.length) say(failed[0]!.message ?? 'Some could not be sent.');
				else if (got.value.results.some((r) => r.listening === 0))
					say(
						'It is in your Inbox, but no rule tells your first mate: turn on the Infinitary Inbox events rule in Settings → Automation.'
					);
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
			`Sent ${waiting.length} to your first mate. ${waiting.length === 1 ? 'It is' : 'They are'} in your Inbox.`
		);
	};
	const sendLine = (e: FeedItem) =>
		sendLater([{ event: e.cursor }], 'Sent to your first mate. It is in your Inbox.');
	const handNote = (n: Note) =>
		sendLater([{ notification: n.id }], 'Sent to your first mate. It is in your Inbox as a note.');
	const sendReview = (r: Review) =>
		sendLater(
			[{ review: r.topic ?? r.pr.url }],
			`Sent to your first mate: review ${r.pr.repo} #${r.pr.number}`
		);

	const markRead = async (n: Note) => {
		const got = await call(integrations, BRIDGE, 'notification_state', {
			id: n.id,
			state: 'dismissed'
		});
		if (!got.ok)
			return say(got.waiting ? "Allow it in Infinitary's card, then try again." : got.message);
		say('Marked read', () => {
			void call(integrations, BRIDGE, 'notification_state', { id: n.id, state: 'open' }).then(() =>
				refresh()
			);
		});
		await refresh();
	};

	const reply = async (n: Note, text: string) => {
		const got = await call(integrations, BRIDGE, 'tell_fleet', { text, re: n.id });
		if (!got.ok)
			return say(
				got.waiting
					? "Allow the bridge to send it in Infinitary's card, then send again."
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
		if (r.notification)
			void call(integrations, BRIDGE, 'notification_state', {
				id: r.notification,
				state: 'dismissed'
			});
		say(`${verb} ${r.pr.repo} #${r.pr.number} on GitHub`);
		return true;
	};

	const tell = async (text: string, to: string[] | 'fleet', kind: 'note' | 'question') => {
		const got = await call(integrations, BRIDGE, 'tell_fleet', { text, to, kind });
		if (!got.ok) {
			say(
				got.waiting
					? "Allow the bridge to send it in Infinitary's card, then send again."
					: got.message
			);
			return false;
		}
		say(to === 'fleet' ? `Posted to ${fleet}` : 'Sent');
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
			await refresh();
			if (reach !== 'running')
				say(
					'Still out of reach. Start the bridge from your terminal: wheelhouse fleet-bridge start'
				);
			return;
		}
		await call(integrations, BRIDGE, 'bridge_sync');
		await refresh();
		say(`Synced with ${fleet}`);
	};

	const finish = async (choice: { share: boolean; inbound: boolean }) => {
		const got = await call<Status>(integrations, BRIDGE, 'bridge_setup', choice);
		if (!got.ok)
			return say(
				got.waiting ? "Allow it in Infinitary's card, then press Finish again." : got.message
			);
		await store.set('connected', true);
		setConnected(true);
		setTab('feed');
		say(`Connected to ${got.value.fleet?.name ?? fleet}`);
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
	const lastSync = status?.lastSync ? ago(status.lastSync, now) : null;

	return (
		<div className="fp">
			<style>{styles}</style>
			{reach === null && !status ? (
				<div className="fp-view">
					<Empty>Reading the Fleet bridge</Empty>
				</div>
			) : mode === 'new' ? (
				<div className="fp-view">
					<Setup
						integrations={integrations}
						status={status}
						reach={reach ?? 'missing'}
						waitingWords={waitingWords}
						refresh={refresh}
						toast={say}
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
								items={status?.feed?.items ?? []}
								fleet={fleet}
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
								open={notes.open}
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
										r.sent ||
										sent.has(`r:${r.pr.url}`) ||
										(!!r.notification &&
											(sent.has(`n:${r.notification}`) ||
												!!notes.open.find((n) => n.id === r.notification)?.handing))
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
							<Tell people={people} fleet={fleet} me={me} off={off} onSend={tell} />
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
							<b>Connection lost.</b> The bridge is out of reach. Showing{' '}
							<span className="mono">{fleet}</span> as of the last sync
							{lastSync ? (
								<>
									, <span className="mono">{lastSync}</span> ago
								</>
							) : null}
							. Actions wait until it is back.
						</span>
						<button type="button" className="go" onClick={() => void sync()}>
							Reconnect
						</button>
					</>
				) : (
					<>
						<span className={`fp-dot ${status?.problems.length ? 'warn' : 'ok'}`} />
						<span>
							Bridge: connected to fleet <span className="mono">{fleet}</span> as ship{' '}
							<span className="mono">{status?.paired?.ship}</span> · last sync{' '}
							<span className="mono">{lastSync ?? 'not yet'}</span>
							{lastSync && lastSync !== 'now' ? ' ago' : ''} · reviews post to GitHub as you
							{status?.problems.length ? <> · {status.problems[0]}</> : null}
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
