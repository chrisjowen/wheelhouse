import type { PanelIntegrations } from '@infinitary/contracts';
import { Badge, Button, Disclosure, Empty, MicroLabel, Row, TextArea } from '@infinitary/ui';
import { useEffect, useState } from 'react';
import {
	prFacts,
	type FeedItem,
	type Note,
	type Person,
	type PrFacts,
	type Review,
	type Verdict
} from './fleet';

/** The Fleet panel's five views, drawn from what Fleetyard answered. */

export const ago = (at: number, now: number) => {
	const s = Math.max(0, Math.round((now - at) / 1000));
	if (s < 60) return 'now';
	if (s < 3600) return `${Math.floor(s / 60)}m`;
	if (s < 86400) return `${Math.floor(s / 3600)}h`;
	return `${Math.floor(s / 86400)}d`;
};

const initials = (name: string) =>
	name
		.split(/\s+/)
		.map((w) => w[0] ?? '')
		.join('')
		.slice(0, 2)
		.toUpperCase() || '?';

export function Avatar({ name, me, online }: { name: string; me?: boolean; online?: boolean }) {
	return (
		<span className={`fp-av${me ? 'me' : ''}`} aria-hidden="true">
			{initials(name)}
			{online === undefined ? null : <span className={`pres${online ? 'on' : ''}`} />}
		</span>
	);
}

/** What "→ First mate" draws: a button, or what became of it. */
export function FirstMateButton({
	sent,
	off,
	onSend,
	label = '→ First mate'
}: {
	sent: boolean;
	off: boolean;
	onSend: () => void;
	label?: string;
}) {
	if (sent) return <span className="fp-fm sent">Sent</span>;
	return (
		<button
			type="button"
			className="fp-fm"
			aria-disabled={off}
			title={
				off
					? 'Fleetyard is out of reach. This waits until it is back.'
					: 'Hand this to your first mate in Infinitary'
			}
			onClick={(e) => {
				e.stopPropagation();
				if (!off) onSend();
			}}
		>
			{label}
		</button>
	);
}

// --- Feed --------------------------------------------------------------------------------------

type Filter = 'all' | 'prs' | 'tasks' | 'mine';
const FILTERS: [Filter, string][] = [
	['all', 'All'],
	['prs', 'Pull requests'],
	['tasks', 'Tasks'],
	['mine', 'Mine']
];
const matches = (f: Filter, e: FeedItem) =>
	f === 'all' ||
	(f === 'prs' && (e.type === 'pr' || e.type === 'review')) ||
	(f === 'tasks' && e.type === 'task') ||
	(f === 'mine' && (e.mine || e.forYou));

export type Sendable = {
	label: string;
	item: { notification?: string; event?: number; review?: string };
};

export function Feed(props: {
	items: FeedItem[];
	fleet: string;
	now: number;
	off: boolean;
	waiting: Sendable[];
	lastSent: string | null;
	onSendAll: () => void;
	onSend: (e: FeedItem) => void;
}) {
	const [filter, setFilter] = useState<Filter>('all');
	const [open, setOpen] = useState<number | null>(null);
	const list = props.items.filter((e) => matches(filter, e));
	const n = props.waiting.length;
	return (
		<div>
			{n ? (
				<button
					type="button"
					className="fp-sendbar"
					aria-disabled={props.off}
					onClick={() => !props.off && props.onSendAll()}
				>
					<span>
						Send to first mate
						<span className="sub">
							{n} {n === 1 ? 'thing waits' : 'things wait'} on you:{' '}
							{props.waiting
								.slice(0, 2)
								.map((w) => w.label)
								.join(' · ')}
							{n > 2 ? ' …' : ''}
						</span>
					</span>
					<span className="arrow">→</span>
				</button>
			) : (
				<div className="fp-sendbar done">
					<span>
						Your first mate has everything
						<span className="sub">
							{props.lastSent ? `Last sent ${props.lastSent}` : 'Nothing waits on you'}
						</span>
					</span>
				</div>
			)}
			<div className="fp-chips" role="group" aria-label="Show">
				{FILTERS.map(([k, label]) => (
					<button
						key={k}
						type="button"
						className="fp-chip"
						aria-pressed={filter === k}
						onClick={() => setFilter(k)}
					>
						{label} <span className="fp-n">{props.items.filter((e) => matches(k, e)).length}</span>
					</button>
				))}
			</div>
			{list.length === 0 ? (
				<Empty>Nothing here yet</Empty>
			) : (
				list.map((e) => (
					<div
						key={e.cursor}
						className={`fp-ev${open === e.cursor ? 'open' : ''}`}
						role="button"
						tabIndex={0}
						onClick={() => setOpen(open === e.cursor ? null : e.cursor)}
						onKeyDown={(k) => k.key === 'Enter' && setOpen(open === e.cursor ? null : e.cursor)}
					>
						<span className={`fp-dot ${e.tone}`} />
						<Avatar name={e.who?.name ?? 'Fleet'} me={e.mine} />
						<span className="body">
							{e.text}
							{e.quote ? <span className="quote">{e.quote}</span> : null}
							<span className="fp-meta">
								{e.pr ? `${e.pr.repo} #${e.pr.number}` : (e.task?.project ?? props.fleet)}
							</span>
						</span>
						<span className="side">
							<span className="fp-age">{ago(e.at, props.now)}</span>
							{e.mine ? null : (
								<FirstMateButton sent={!!e.sent} off={props.off} onSend={() => props.onSend(e)} />
							)}
						</span>
						{open === e.cursor ? (
							<div className="more">
								From <span className="mono">{e.ship ?? e.who?.name ?? 'the fleet'}</span> · event{' '}
								<span className="mono">{e.kind}</span>
								{e.pr ? (
									<>
										{' · '}
										<a
											href={e.pr.url}
											target="_blank"
											rel="noreferrer"
											onClick={(x) => x.stopPropagation()}
										>
											Open on GitHub
										</a>
									</>
								) : null}
							</div>
						) : null}
					</div>
				))
			)}
		</div>
	);
}

// --- Members -----------------------------------------------------------------------------------

const stepTone = (step: string | null) =>
	!step
		? 'idle'
		: /wait/i.test(step)
			? 'captain'
			: /landed|merged|done/i.test(step)
				? 'ok'
				: 'busy';

function Member({ p }: { p: Person }) {
	const via = p.current.some((t) => t.infinitary) ? 'Infinitary' : p.machines ? 'Wheelhouse' : null;
	return (
		<div className="fp-mem">
			<Avatar name={p.name} me={p.you} online={p.online} />
			<span className="nm">
				{p.name}
				{p.you ? <span className="you">(you)</span> : null}
				{via ? <span className="fp-tool">{via}</span> : null}
			</span>
			<span className="sub">
				{p.login ? `@${p.login} · ` : ''}
				{p.online ? 'connected now' : 'away'}
				{p.machines ? ` · ${p.machines} ${p.machines === 1 ? 'machine' : 'machines'}` : ''}
			</span>
			<div className="tasks">
				{p.current.length ? (
					p.current
						.slice(0, 4)
						.map((t) => (
							<Row
								key={t.task.id}
								title={t.task.title}
								tone={stepTone(t.step)}
								toneLabel={t.step ?? 'No step yet'}
								word={t.pr?.state === 'merged' ? 'merged' : (t.step ?? undefined)}
								trailing={t.task.project ?? undefined}
							/>
						))
				) : (
					<Empty>No task under way</Empty>
				)}
			</div>
		</div>
	);
}

export function Members({ people }: { people: Person[] }) {
	const on = people.filter((p) => p.online);
	const off = people.filter((p) => !p.online);
	return (
		<div>
			<MicroLabel count={on.length}>Connected now</MicroLabel>
			{on.length ? (
				on.map((p) => <Member key={p.id} p={p} />)
			) : (
				<Empty>Nobody is connected now</Empty>
			)}
			<MicroLabel count={off.length}>Away</MicroLabel>
			{off.length ? off.map((p) => <Member key={p.id} p={p} />) : <Empty>Nobody is away</Empty>}
			<p className="fp-hint">
				Wheelhouse members share their first mate's work. Infinitary members share theirs through
				Fleetyard: their first mate reports it, or the Fleet bridge shares every step.
			</p>
		</div>
	);
}

// --- For you -----------------------------------------------------------------------------------

const KIND_TONE: Record<string, 'accent' | 'warn' | 'danger' | 'neutral'> = {
	review: 'accent',
	verdict: 'accent',
	question: 'accent',
	waiting: 'warn',
	alert: 'danger'
};

const KIND_WORD: Record<string, string> = {
	review: 'Review',
	verdict: 'Verdict',
	question: 'Question',
	waiting: 'Waiting on you',
	alert: 'Alert',
	fyi: 'FYI',
	note: 'Note'
};

function why(n: Note): string {
	const by =
		n.via === 'rule' && n.rule
			? `Rule ${n.rule}`
			: n.via === 'default'
				? 'The default for this kind'
				: n.via === 'manual' || n.via === 'slash'
					? `${n.from ?? 'Someone'} sent it by hand`
					: n.via === 'passage'
						? "A project's passage step"
						: 'The fleet';
	return by;
}

function NoteCard(props: {
	n: Note;
	now: number;
	off: boolean;
	onHand: () => void;
	onRead: () => void;
	onReply: (text: string) => void;
}) {
	const { n } = props;
	const [replying, setReplying] = useState(false);
	const [text, setText] = useState('');
	const open =
		n.actions.find((a) => a.kind === 'open' && a.href) ??
		(n.pr ? { label: 'Open pull request', href: n.pr.url } : null);
	const canReply =
		n.actions.some((a) => a.kind === 'reply') || n.kind === 'question' || n.kind === 'waiting';
	const handed = n.handing || n.state === 'handed_to_firstmate';
	const send = () => {
		if (!text.trim()) return;
		props.onReply(text.trim());
		setText('');
		setReplying(false);
	};
	return (
		<div className={`fp-card${n.state !== 'open' ? 'read' : ''}`}>
			<div className="top">
				<Badge tone={KIND_TONE[n.kind] ?? 'neutral'}>{KIND_WORD[n.kind] ?? n.kind}</Badge>
				<span className="src">{n.pr ? `${n.pr.repo} #${n.pr.number}` : (n.from ?? '')}</span>
				<span className="fp-age">{ago(n.at, props.now)}</span>
			</div>
			<h4>{n.title}</h4>
			{n.body ? <p>{n.body}</p> : null}
			<div className="why">
				Why you got this: {why(n)}
				{n.source ? (
					<>
						<br />
						<span className="mono">{n.source}</span>
					</>
				) : null}
			</div>
			{n.state === 'open' ? (
				<div className="fp-acts">
					{n.kind === 'fyi' ? null : handed ? (
						<span className="fp-fm sent">Sent to first mate</span>
					) : (
						<Button
							size="sm"
							variant="primary"
							off={props.off}
							note={props.off ? 'Fleetyard is out of reach' : undefined}
							onClick={props.onHand}
						>
							Send to first mate
						</Button>
					)}
					{canReply ? (
						<Button size="sm" variant="secondary" off={props.off} onClick={() => setReplying(true)}>
							Reply
						</Button>
					) : null}
					{open?.href ? (
						<a className="fp-chip" href={open.href} target="_blank" rel="noreferrer">
							{open.label || 'Open'}
						</a>
					) : null}
					<Button size="sm" variant="ghost" off={props.off} onClick={props.onRead}>
						Mark read
					</Button>
				</div>
			) : (
				<div className="past">
					{n.state === 'handed_to_firstmate'
						? 'Your first mate handled it'
						: n.state === 'dismissed'
							? 'Marked read'
							: n.state}
				</div>
			)}
			{replying ? (
				<div className="fp-composer">
					<TextArea value={text} onChange={(e) => setText(e.target.value)} onSend={send} />
					<div className="fp-acts" style={{ marginTop: 0 }}>
						<Button size="sm" variant="primary" onClick={send}>
							Send reply
						</Button>
						<Button size="sm" variant="ghost" onClick={() => setReplying(false)}>
							Cancel
						</Button>
						<span className="fp-hint">⌘ Enter sends</span>
					</div>
				</div>
			) : null}
		</div>
	);
}

export function ForYou(props: {
	open: Note[];
	done: Note[];
	now: number;
	off: boolean;
	onHand: (n: Note) => void;
	onRead: (n: Note) => void;
	onReply: (n: Note, text: string) => void;
}) {
	const needs = props.open.filter((n) => n.kind !== 'fyi' && n.kind !== 'note');
	const fyi = props.open.filter((n) => n.kind === 'fyi' || n.kind === 'note');
	const card = (n: Note) => (
		<NoteCard
			key={n.id}
			n={n}
			now={props.now}
			off={props.off}
			onHand={() => props.onHand(n)}
			onRead={() => props.onRead(n)}
			onReply={(t) => props.onReply(n, t)}
		/>
	);
	return (
		<div>
			<MicroLabel count={needs.length}>Needs you</MicroLabel>
			{needs.length ? needs.map(card) : <Empty>Nothing needs you</Empty>}
			<MicroLabel count={fyi.length}>For your information</MicroLabel>
			{fyi.length ? fyi.map(card) : <Empty>No news</Empty>}
			<Disclosure label="Done" count={props.done.length}>
				{props.done.length ? props.done.map(card) : <Empty>Nothing done yet</Empty>}
			</Disclosure>
		</div>
	);
}

// --- Reviews -----------------------------------------------------------------------------------

function DiffBar({ add, del }: { add: number; del: number }) {
	const total = add + del || 1;
	const ga = Math.round((5 * add) / total);
	const gd = Math.min(5 - ga, Math.max(del ? 1 : 0, Math.round((5 * del) / total)));
	return (
		<span className="fp-diff" aria-hidden="true">
			{Array.from({ length: 5 }, (_, i) => (
				<i key={i} className={i < ga ? 'a' : i < ga + gd ? 'd' : ''} />
			))}
		</span>
	);
}

function ReviewCard(props: {
	r: Review;
	integrations: PanelIntegrations;
	now: number;
	off: boolean;
	onReview: (r: Review, verdict: Verdict, text: string) => Promise<boolean>;
	onSend: (r: Review) => void;
}) {
	const { r } = props;
	const [facts, setFacts] = useState<PrFacts | null>(null);
	const [compose, setCompose] = useState<'REQUEST_CHANGES' | 'COMMENT' | null>(null);
	const [text, setText] = useState('');
	useEffect(() => {
		let live = true;
		void prFacts(props.integrations, r.pr).then((got) => live && got.ok && setFacts(got.value));
		return () => {
			live = false;
		};
	}, [props.integrations, r.pr]);
	const add = facts?.add ?? r.add;
	const del = facts?.del ?? r.del;
	const files = facts?.files ?? r.files;
	const submit = async () => {
		if (!compose || !text.trim()) return;
		if (await props.onReview(r, compose, text.trim())) {
			setCompose(null);
			setText('');
		}
	};
	return (
		<div className="fp-card">
			<div className="top">
				<span className="src">
					{r.pr.repo} #{r.pr.number}
				</span>
				<span className="fp-age">{ago(r.at, props.now)}</span>
			</div>
			<h4>{r.pr.title ?? `${r.pr.repo} #${r.pr.number}`}</h4>
			<div className="fp-prline">
				<span className="k">
					{r.by ? <Avatar name={r.by} /> : null}
					{r.by ?? 'Someone'} {r.via}
				</span>
				{facts ? (
					<span className="k">
						<span className={`fp-dot ${facts.checks.tone}`} />
						{facts.checks.words}
					</span>
				) : null}
				{add !== null && del !== null ? (
					<span className="k mono">
						<DiffBar add={add} del={del} /> <span className="fp-add">+{add}</span>{' '}
						<span className="fp-del">−{del}</span>
						{files !== null ? ` · ${files} files` : ''}
					</span>
				) : null}
			</div>
			<div className="fp-acts">
				<Button
					size="sm"
					variant="primary"
					off={props.off}
					onClick={() => void props.onReview(r, 'APPROVE', '')}
				>
					Approve
				</Button>
				<Button
					size="sm"
					variant="secondary"
					off={props.off}
					onClick={() => setCompose('REQUEST_CHANGES')}
				>
					Request changes
				</Button>
				<Button size="sm" variant="secondary" off={props.off} onClick={() => setCompose('COMMENT')}>
					Comment
				</Button>
				<FirstMateButton sent={!!r.sent} off={props.off} onSend={() => props.onSend(r)} />
				<a className="fp-chip" href={r.pr.url} target="_blank" rel="noreferrer">
					Open on GitHub
				</a>
			</div>
			{compose ? (
				<div className="fp-composer">
					<TextArea
						value={text}
						onChange={(e) => setText(e.target.value)}
						onSend={() => void submit()}
					/>
					<div className="fp-acts" style={{ marginTop: 0 }}>
						<Button
							size="sm"
							variant={compose === 'REQUEST_CHANGES' ? 'danger' : 'primary'}
							onClick={() => void submit()}
						>
							{compose === 'REQUEST_CHANGES' ? 'Request changes' : 'Comment'}
						</Button>
						<Button size="sm" variant="ghost" onClick={() => setCompose(null)}>
							Cancel
						</Button>
						<span className="fp-hint">Posted on GitHub as you · ⌘ Enter</span>
					</div>
				</div>
			) : null}
		</div>
	);
}

export type ReviewDone = {
	url: string;
	repo: string;
	number: number;
	title: string;
	verb: string;
	at: number;
};

export function Reviews(props: {
	reviews: Review[];
	done: ReviewDone[];
	integrations: PanelIntegrations;
	now: number;
	off: boolean;
	onReview: (r: Review, verdict: Verdict, text: string) => Promise<boolean>;
	onSend: (r: Review) => void;
}) {
	const waiting = props.reviews.filter((r) => !props.done.some((d) => d.url === r.pr.url));
	return (
		<div>
			<MicroLabel count={waiting.length}>Waiting for your review</MicroLabel>
			{waiting.length ? (
				waiting.map((r) => (
					<ReviewCard
						key={r.pr.url}
						r={r}
						integrations={props.integrations}
						now={props.now}
						off={props.off}
						onReview={props.onReview}
						onSend={props.onSend}
					/>
				))
			) : (
				<Empty>No pull requests wait for you</Empty>
			)}
			<Disclosure label="Done" count={props.done.length}>
				{props.done.length ? (
					props.done.map((d) => (
						<Row
							key={d.url + d.at}
							title={d.title}
							tone="ok"
							toneLabel={d.verb}
							word={d.verb.toLowerCase()}
							trailing={`#${d.number}`}
						/>
					))
				) : (
					<Empty>Nothing reviewed here yet</Empty>
				)}
			</Disclosure>
		</div>
	);
}

// --- Tell --------------------------------------------------------------------------------------

export function Tell(props: {
	people: Person[];
	fleet: string;
	me: string;
	off: boolean;
	onSend: (text: string, to: string[] | 'fleet', kind: 'note' | 'question') => Promise<boolean>;
}) {
	const [to, setTo] = useState<string[]>([]);
	const [kind, setKind] = useState<'note' | 'question'>('note');
	const [text, setText] = useState('');
	const others = props.people.filter((p) => !p.you && p.login);
	const named = (t: string) => {
		const at = [...t.matchAll(/@([A-Za-z0-9-]+)/g)].map((m) => m[1]!.toLowerCase());
		const logins = others.map((p) => p.login!.toLowerCase());
		const hit = at.filter((l) => logins.includes(l));
		if (hit.length) setTo([...new Set(hit)]);
	};
	const toWords = to.length
		? to.map((l) => others.find((p) => p.login!.toLowerCase() === l)?.name ?? l).join(', ')
		: 'the fleet';
	const send = async () => {
		if (!text.trim()) return;
		if (await props.onSend(text.trim(), to.length ? to : 'fleet', kind)) setText('');
	};
	const away = to.length
		? others.filter((p) => to.includes(p.login!.toLowerCase()) && !p.online)
		: others.filter((p) => !p.online);
	return (
		<div>
			<MicroLabel>Tell the fleet</MicroLabel>
			<div className="fp-lbl">To</div>
			<div className="fp-chips" role="group" aria-label="To" style={{ marginTop: 0 }}>
				<button
					type="button"
					className="fp-chip"
					aria-pressed={!to.length}
					onClick={() => setTo([])}
				>
					Everyone
				</button>
				{others.map((p) => {
					const l = p.login!.toLowerCase();
					return (
						<button
							key={p.id}
							type="button"
							className={`fp-chip${p.online ? '' : 'away'}`}
							aria-pressed={to.includes(l)}
							onClick={() => setTo(to.includes(l) ? to.filter((x) => x !== l) : [...to, l])}
						>
							@{p.login}
							{p.online ? '' : ' · away'}
						</button>
					);
				})}
			</div>
			<div className="fp-lbl">As</div>
			<div className="fp-chips" role="group" aria-label="Kind" style={{ marginTop: 0 }}>
				<button
					type="button"
					className="fp-chip"
					aria-pressed={kind === 'note'}
					onClick={() => setKind('note')}
				>
					A note
				</button>
				<button
					type="button"
					className="fp-chip"
					aria-pressed={kind === 'question'}
					onClick={() => setKind('question')}
				>
					A question
				</button>
			</div>
			<TextArea
				value={text}
				onChange={(e) => {
					setText(e.target.value);
					named(e.target.value);
				}}
				onSend={() => void send()}
				style={{ minHeight: 84 }}
			/>
			<div className="fp-acts">
				<Button size="sm" variant="primary" off={props.off} onClick={() => void send()}>
					Send to the fleet
				</Button>
				<span className="fp-hint">⌘ Enter sends · type @ to name someone</span>
			</div>
			<div className="fp-preview">
				<div className="fp-lbl" style={{ marginTop: 0 }}>
					{to.length
						? `${toWords} ${to.length > 1 ? 'each get' : 'gets'} a card`
						: 'The fleet feed will show'}
				</div>
				<div className="fp-ev" style={{ cursor: 'default' }}>
					<span className="fp-dot captain" />
					<Avatar name={props.me} me />
					<span className="body">
						You {kind === 'question' ? 'asked' : 'told'} {toWords}
						<span className="quote">{text.trim() || 'Your message'}</span>
						<span className="fp-meta">{props.fleet} · from Infinitary</span>
					</span>
					<span className="fp-age">now</span>
				</div>
				{away.length ? (
					<div className="fp-hint">
						{away.map((p) => p.name).join(', ')} {away.length > 1 ? 'are' : 'is'} away and will see
						it when back.
					</div>
				) : null}
			</div>
		</div>
	);
}
