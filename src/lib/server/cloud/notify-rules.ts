import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
	DEFAULTS,
	decide,
	isNotifyKind,
	isRuleEvent,
	line,
	parseRecipients,
	ruleNotification,
	ruleWords,
	type KindDefault,
	type NotifyKind,
	type NotifyRule,
	type NotifyTo,
	type OutgoingNotification,
	type PendingSend,
	type RuleEvent,
	type RuleInput,
	type SendMode,
	type SentRecord
} from '../../notifications';
import type { OutgoingShipEvent } from '../../shipevents';
import type { NotifyResult } from './notifications';

/**
 * The captain's Fleet alerts (wheelhouse-cloud docs/notifications.md, "Rules"): which of
 * their ship's events become notifications, to whom, and whether to ask first. They live
 * and run here, in the captain's own Wheelhouse: Fleetyard never sees them, only what they
 * send.
 *
 * - **Rules** are made in plain words with Firstmate (its `fleet-alert` card's **Keep this
 *   alert**), in Fleet → Alerts, or by a passage's Notify the fleet step (`made.via:
 *   passage`, always sent at once). The first that matches an event wins: one for its
 *   project before one for all projects, then the newest.
 * - **Defaults** say what an event no rule covers does. Until the captain chooses, a PR
 *   raised, a task blocked and a preview ready ask first; nothing else is sent.
 * - **Ask me first** keeps the send waiting as a card in the Fleet thread (Send, Not this
 *   time, Always, Never) until the captain answers, for a day.
 * - **Sent lately** keeps the last 50 sends from here, with how each was made and to
 *   which fleet.
 * - Sends go only to the captain's current fleet (the one ship events go to), and none go
 *   while it can't take them (its Fleet chat off, a gateway without notifications): the
 *   page says why once, rather than a failed send per event.
 *
 * Kept in `<config>/cloud/notify-rules.json`.
 */

export const RULES_SCHEMA = 'wheelhouse-notify-rules.v1';

const MAX_RULES = 100;
const MAX_ASKS = 50;
const MAX_SENT = 50;
/** An ask not answered within a day is no longer news. */
const ASK_TTL_MS = 24 * 60 * 60_000;

interface Kept {
	schema: typeof RULES_SCHEMA;
	rules: NotifyRule[];
	defaults: Partial<Record<RuleEvent, KindDefault>>;
	asks: PendingSend[];
	sent: SentRecord[];
}

const empty = (): Kept => ({ schema: RULES_SCHEMA, rules: [], defaults: {}, asks: [], sent: [] });
const isObj = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);
const SENDS: SendMode[] = ['auto', 'ask', 'off'];
const PROJECT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** A recipients value as kept or sent: `{ fleet }`, `{ people }` or `{ team }`, else null. */
export function toOf(v: unknown): NotifyTo | null {
	if (typeof v === 'string') return parseRecipients(v);
	if (!isObj(v)) return null;
	if (v.fleet === true) return { fleet: true };
	if (Array.isArray(v.people))
		return parseRecipients(v.people.filter((p) => typeof p === 'string').join(','));
	if (typeof v.team === 'string') return parseRecipients(`team:${v.team}`);
	return null;
}

/** One rule as kept or sent from a page, checked; null when it is not one. */
export function ruleOf(v: unknown, now: number): NotifyRule | null {
	if (
		!isObj(v) ||
		!isRuleEvent(v.on) ||
		!isNotifyKind(v.as) ||
		v.as === 'health' ||
		v.as === 'verdict'
	)
		return null;
	const to = toOf(v.to);
	if (!to) return null;
	const projects = Array.isArray(v.projects)
		? v.projects.filter((p): p is string => typeof p === 'string' && PROJECT.test(p)).slice(0, 20)
		: null;
	const made = isObj(v.made) ? v.made : {};
	const via = made.via === 'chat' || made.via === 'passage' ? made.via : 'settings';
	const words = line(made.words, 300);
	const draft = {
		on: v.on,
		projects: projects?.length ? projects : null,
		match: line(v.match, 60),
		to,
		as: v.as,
		send: SENDS.includes(v.send as SendMode) ? (v.send as SendMode) : 'ask'
	};
	return {
		id:
			typeof v.id === 'string' && /^r_[A-Za-z0-9]{4,20}$/.test(v.id)
				? v.id
				: `r_${randomBytes(6).toString('hex')}`,
		name: line(v.name, 80) ?? ruleWords(draft),
		...draft,
		title: line(v.title, 120),
		enabled: v.enabled !== false,
		made: { via, at: typeof made.at === 'number' ? made.at : now, ...(words ? { words } : {}) },
		fired: typeof v.fired === 'number' && v.fired >= 0 ? Math.floor(v.fired) : 0,
		lastFiredAt: typeof v.lastFiredAt === 'number' ? v.lastFiredAt : null
	};
}

function defaultOf(v: unknown): KindDefault | null {
	if (!isObj(v) || !SENDS.includes(v.send as SendMode) || !isNotifyKind(v.as)) return null;
	const to = toOf(v.to);
	return to ? { send: v.send as SendMode, to, as: v.as } : null;
}

export function parseKept(v: unknown, now: number): Kept {
	if (!isObj(v) || v.schema !== RULES_SCHEMA) return empty();
	const defaults: Kept['defaults'] = {};
	if (isObj(v.defaults))
		for (const [k, d] of Object.entries(v.defaults)) {
			const got = defaultOf(d);
			if (isRuleEvent(k) && got) defaults[k] = got;
		}
	return {
		schema: RULES_SCHEMA,
		rules: Array.isArray(v.rules)
			? v.rules
					.map((r) => ruleOf(r, now))
					.filter((r): r is NotifyRule => !!r)
					.slice(0, MAX_RULES)
			: [],
		defaults,
		asks: Array.isArray(v.asks)
			? (v.asks as PendingSend[])
					.filter((a) => isObj(a) && typeof a.id === 'string')
					.slice(-MAX_ASKS)
			: [],
		sent: Array.isArray(v.sent)
			? (v.sent as SentRecord[]).filter((s) => isObj(s)).slice(-MAX_SENT)
			: []
	};
}

/** A ship event as a rule reads it; null for a kind no rule is on. */
export function ruleInput(e: OutgoingShipEvent): RuleInput | null {
	if (!isRuleEvent(e.kind)) return null;
	return {
		id: e.id,
		kind: e.kind,
		task: e.task,
		...(e.step ? { step: e.step } : {}),
		...(e.pr ? { pr: e.pr } : {}),
		...(e.item ? { item: { name: e.item.name, url: e.item.url } } : {})
	};
}

/** A passage step that tells the fleet, as `notify: { to, as }` on the step (docs/notifications.md). */
export interface StepNotify {
	to: NotifyTo;
	as: NotifyKind;
}

export interface NotifyRulesDeps {
	/** One notification sent to a fleet (FleetNotify.send). */
	send: (
		fleet: string,
		out: OutgoingNotification
	) => Promise<NotifyResult<{ id: string | null; recipients: number | null }>>;
	/**
	 * The fleet a rule's sends go to now (the captain's current one), none, or why none
	 * can go out.
	 */
	fleets: () => Promise<
		{ ok: true; fleets: { slug: string; name: string }[] } | { ok: false; why: string }
	>;
	/** A pending ask or a change to the rules: pages hear it. */
	changed?: () => void;
	now?: () => number;
}

export class NotifyRules {
	private kept: Kept | null = null;
	private writing: Promise<void> = Promise.resolve();
	/** Why the last events were not sent at all, or null while they go out. */
	private held: string | null = null;
	private now: () => number;

	constructor(
		readonly file: string,
		private deps: NotifyRulesDeps
	) {
		this.now = deps.now ?? Date.now;
	}

	private async load(): Promise<Kept> {
		if (this.kept) return this.kept;
		let v: unknown = null;
		try {
			v = JSON.parse(await readFile(this.file, 'utf8'));
		} catch {
			// none yet
		}
		this.kept = parseKept(v, this.now());
		return this.kept;
	}

	private save(): Promise<void> {
		const text = JSON.stringify(this.kept ?? empty(), null, '\t') + '\n';
		this.writing = this.writing
			.catch(() => {})
			.then(async () => {
				await mkdir(path.dirname(this.file), { recursive: true });
				const tmp = `${this.file}.${process.pid}.tmp`;
				await writeFile(tmp, text, { mode: 0o600 });
				await rename(tmp, this.file);
			});
		return this.writing;
	}

	/** Fleet → Alerts: the rules, each kind's default (the captain's, else the built-in), and Sent lately. */
	async view() {
		const k = await this.load();
		return {
			schema: RULES_SCHEMA,
			rules: k.rules,
			defaults: Object.fromEntries(
				(Object.keys(DEFAULTS) as RuleEvent[]).map((e) => [e, k.defaults[e] ?? DEFAULTS[e]])
			) as Record<RuleEvent, KindDefault>,
			sent: [...k.sent].reverse(),
			held: this.held
		};
	}

	/** The sends waiting on the captain, newest last; those older than a day are dropped. */
	async asks(): Promise<PendingSend[]> {
		const k = await this.load();
		const cutoff = this.now() - ASK_TTL_MS;
		if (k.asks.some((a) => a.at < cutoff)) {
			k.asks = k.asks.filter((a) => a.at >= cutoff);
			await this.save();
		}
		return k.asks;
	}

	/** Keeps a rule: a new one, or one of the captain's changed (by id). */
	async put(v: unknown): Promise<NotifyResult<NotifyRule>> {
		const k = await this.load();
		const rule = ruleOf(v, this.now());
		if (!rule)
			return {
				ok: false,
				status: 400,
				message: 'That is not a rule: name an event, who to tell and as what.'
			};
		const i = k.rules.findIndex((r) => r.id === rule.id);
		if (i >= 0)
			k.rules[i] = { ...rule, fired: k.rules[i].fired, lastFiredAt: k.rules[i].lastFiredAt };
		else {
			if (k.rules.length >= MAX_RULES)
				return { ok: false, status: 409, message: `At most ${MAX_RULES} alerts.` };
			k.rules.push(rule);
		}
		await this.save();
		this.deps.changed?.();
		return { ok: true, value: i >= 0 ? k.rules[i] : rule };
	}

	async remove(id: string): Promise<boolean> {
		const k = await this.load();
		const before = k.rules.length;
		k.rules = k.rules.filter((r) => r.id !== id);
		if (k.rules.length === before) return false;
		await this.save();
		this.deps.changed?.();
		return true;
	}

	/** Sets what an event kind does when no rule covers it. */
	async setDefault(on: unknown, v: unknown): Promise<NotifyResult<KindDefault>> {
		const d = defaultOf(v);
		if (!isRuleEvent(on) || !d)
			return { ok: false, status: 400, message: 'Name an event and what it does.' };
		const k = await this.load();
		k.defaults[on] = d;
		await this.save();
		this.deps.changed?.();
		return { ok: true, value: d };
	}

	/**
	 * What the ship's events do (see the top): each decided, then sent at once to the
	 * current fleet, or kept as an ask. `steps` names each task's passage step that tells the fleet,
	 * by `<task id>/<step label>`.
	 */
	async take(
		events: OutgoingShipEvent[],
		steps: Map<string, StepNotify> = new Map()
	): Promise<void> {
		if (!events.length) return;
		const k = await this.load();
		const got = await this.deps
			.fleets()
			.catch((e: unknown) => ({ ok: false as const, why: (e as Error)?.message ?? String(e) }));
		const held = got.ok ? null : got.why;
		let changed = held !== this.held;
		this.held = held;
		const fleets = got.ok ? got.fleets : [];
		if (!fleets.length) {
			if (changed) this.deps.changed?.();
			return;
		}
		for (const e of events) {
			const input = ruleInput(e);
			if (!input) continue;
			// A passage step's own notify is a rule of its own (always sent at once), before any other.
			const step =
				input.kind === 'ship.task.step' && input.step
					? steps.get(`${input.task.id}/${input.step}`)
					: undefined;
			const d = step
				? ({ send: 'auto', to: step.to, as: step.as, via: 'passage', rule: null } as const)
				: decide(input, k.rules, k.defaults);
			if (!d) continue;
			const out = ruleNotification(input, d, `wh-${e.id}`.slice(0, 64));
			if (step) out.source.rule = { id: 'r_passage', name: `Passage step: ${input.step}` };
			if (d.rule) {
				d.rule.fired++;
				d.rule.lastFiredAt = this.now();
				changed = true;
			}
			for (const fleet of fleets) {
				if (d.send === 'ask') {
					if (k.asks.some((a) => a.event.id === e.id && a.fleet === fleet.slug)) continue;
					k.asks.push({
						id: `a_${randomBytes(6).toString('hex')}`,
						fleet: fleet.slug,
						fleetName: fleet.name,
						at: this.now(),
						event: { id: e.id, kind: e.kind },
						draft: out,
						rule: d.rule ? { id: d.rule.id, name: d.rule.name } : null,
						on: input.kind,
						project: input.task.project ?? null
					});
					k.asks = k.asks.slice(-MAX_ASKS);
					changed = true;
				} else await this.deliver(fleet.slug, out, fleet.name);
			}
		}
		if (changed) {
			await this.save();
			this.deps.changed?.();
		}
	}

	/** Sends one, and notes it in Sent lately. */
	async deliver(
		fleet: string,
		out: OutgoingNotification,
		fleetName?: string
	): Promise<NotifyResult<{ id: string | null; recipients: number | null }>> {
		const got = await this.deps.send(fleet, out);
		const k = await this.load();
		k.sent.push({
			id: got.ok ? got.value.id : null,
			fleet,
			...(fleetName ? { fleetName } : {}),
			at: this.now(),
			kind: out.kind,
			title: out.title,
			to: out.to,
			via: out.source.via,
			rule: out.source.rule?.name ?? null,
			recipients: got.ok ? got.value.recipients : null,
			handed: null,
			error: got.ok ? null : got.message
		});
		k.sent = k.sent.slice(-MAX_SENT);
		await this.save();
		this.deps.changed?.();
		return got;
	}

	/**
	 * The captain's answer to "Send this to the fleet?": `send` it, `skip` it this time,
	 * `always` (it is sent, and its rule, or its kind's default, sends from now on) or
	 * `never` (dropped, and its rule or default is switched off).
	 */
	async answer(
		id: string,
		choice: 'send' | 'skip' | 'always' | 'never'
	): Promise<NotifyResult<null>> {
		const k = await this.load();
		const ask = k.asks.find((a) => a.id === id);
		if (!ask) return { ok: false, status: 404, message: 'That send is no longer waiting.' };
		k.asks = k.asks.filter((a) => a !== ask);
		if (choice === 'always' || choice === 'never') {
			const send: SendMode = choice === 'always' ? 'auto' : 'off';
			const rule = ask.rule ? k.rules.find((r) => r.id === ask.rule!.id) : undefined;
			if (rule) rule.send = send;
			else k.defaults[ask.on] = { ...(k.defaults[ask.on] ?? DEFAULTS[ask.on]), send };
		}
		await this.save();
		if (choice === 'send' || choice === 'always') {
			const got = await this.deliver(ask.fleet, ask.draft, ask.fleetName);
			if (!got.ok) return got;
		}
		this.deps.changed?.();
		return { ok: true, value: null };
	}
}
