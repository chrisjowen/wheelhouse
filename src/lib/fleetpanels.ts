import { awaitsAnswer, escalated, type InboxCard } from '$lib/inbox';
import type { MateTask, SecondMate } from '$lib/types';

/**
 * Fleet panels (the experimental `fleetPanels` flag): what the Fleet pages show
 * as panels, maps and counts, worked out from the data the pages already have.
 */

/** A pill's look: on and well, waiting on the captain, quiet or off, or in trouble. */
export type PanelTone = 'ok' | 'need' | 'idle' | 'trouble';

/** The flag, as every page has it from the root layout. */
export const fleetPanelsOn = (data: Record<string, unknown> | null | undefined): boolean =>
	!!(data?.features as { fleetPanels?: boolean } | undefined)?.fleetPanels;

/** A second mate's state as one pill: its own question first, then whether it can be read. */
export function mateStatus(m: SecondMate): { tone: PanelTone; text: string } {
	if (m.health.online === 'offline') return { tone: 'idle', text: 'Offline' };
	if (m.tone === 'trouble' || m.health.online === 'unknown')
		return { tone: 'trouble', text: 'Not read' };
	if (m.captainDecisions > 0 || m.tone === 'captain') return { tone: 'need', text: 'Needs you' };
	return { tone: 'ok', text: 'Online' };
}

export interface FleetCounts {
	inFlight: number;
	queued: number;
	needsYou: number;
}

/** Work in flight and queued across second mates, and how many of their questions wait on the captain. */
export function mateCounts(mates: SecondMate[]): FleetCounts {
	return mates.reduce(
		(n, m) => ({
			inFlight: n.inFlight + m.inFlight.length,
			queued: n.queued + m.queued.length,
			needsYou: n.needsYou + m.captainDecisions
		}),
		{ inFlight: 0, queued: 0, needsYou: 0 }
	);
}

/**
 * The one question to put first: the oldest a second mate (or the one given)
 * escalated to the captain that still waits for an answer and is not being
 * followed up in the chat. The server already orders the captain's first, oldest first.
 */
export function pressingDecision(
	cards: InboxCard[],
	now: number,
	mateId?: string
): InboxCard | null {
	return (
		cards.find(
			(c) =>
				!!c.secondMate &&
				(mateId === undefined || c.secondMate.id === mateId) &&
				escalated(c) &&
				!c.following &&
				awaitsAnswer(c, now)
		) ?? null
	);
}

/** A second mate's tasks for a short list: in flight, then queued, then landed, at most `limit`. */
export function mateTaskList(
	m: SecondMate,
	limit = 5
): { task: MateTask; lane: 'inFlight' | 'queued' | 'landed' }[] {
	return [
		...m.inFlight.map((task) => ({ task, lane: 'inFlight' as const })),
		...m.queued.map((task) => ({ task, lane: 'queued' as const })),
		...m.landed.map((task) => ({ task, lane: 'landed' as const }))
	].slice(0, limit);
}

/** A task's pill: waiting on the captain, working, queued or done. */
export function taskStatus(task: MateTask, lane: 'inFlight' | 'queued' | 'landed') {
	if (lane === 'landed') return { tone: 'idle' as const, text: task.statusLabel || 'Landed' };
	if (lane === 'queued') return { tone: 'idle' as const, text: task.statusLabel || 'Queued' };
	const tone: PanelTone =
		task.status === 'needs-decision' || task.status === 'needs-review'
			? 'need'
			: task.status === 'blocked' || task.status === 'failed' || task.status === 'lost'
				? 'trouble'
				: 'ok';
	return { tone, text: task.statusLabel || 'In progress' };
}

/** Where a second mate runs, in a few words. */
export function mateWhere(m: SecondMate): string {
	if (m.link) return `${m.link.status?.machine ?? m.link.machine} · via the gateway`;
	if (m.where === 'remote') return m.host ?? 'Another host';
	return 'This computer';
}

/** A second mate's page under Fleet panels. */
export const mateHref = (id: string) => `/second-mates/${encodeURIComponent(id)}`;

/** "12 min ago" from an age in seconds; null when unknown. */
export function ageText(seconds: number | null | undefined): string | null {
	if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return null;
	if (seconds < 60) return 'just now';
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) return `${minutes} min ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 24) return `${hours} h ago`;
	const days = Math.round(hours / 24);
	return `${days} d ago`;
}

/** The same from a timestamp. */
export const sinceText = (iso: string | null | undefined, now: number): string | null => {
	const at = iso ? Date.parse(iso) : NaN;
	return Number.isNaN(at) ? null : ageText(Math.max(0, (now - at) / 1000));
};

/** A second mate's latest doings, newest first: its last word, then tasks started and landed. */
export function mateActivity(
	m: SecondMate,
	now: number,
	limit = 5
): { at: number; when: string; text: string }[] {
	const items: { at: number; text: string }[] = [];
	if (m.lastReport) {
		const age = m.lastReport.ageSeconds;
		items.push({ at: age === null ? 0 : now - age * 1000, text: m.lastReport.text });
	}
	for (const t of m.landed) {
		const at = t.completedOn ? Date.parse(t.completedOn) : NaN;
		if (!Number.isNaN(at)) items.push({ at, text: `Landed ${t.id} (${t.title})` });
	}
	for (const t of [...m.inFlight, ...m.queued]) {
		const at = t.since ? Date.parse(t.since) : NaN;
		if (!Number.isNaN(at))
			items.push({ at, text: `${t.statusLabel || 'Started'}: ${t.id} (${t.title})` });
	}
	return items
		.sort((a, b) => b.at - a.at)
		.slice(0, limit)
		.map((i) => ({
			at: i.at,
			when: i.at ? (ageText(Math.max(0, (now - i.at) / 1000)) ?? '') : '',
			text: i.text
		}));
}
