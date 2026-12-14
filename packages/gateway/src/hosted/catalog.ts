// What a hosted machine can be and what it costs (docs/hosted.md). Prices are display-only: nothing
// here charges anyone.
import { HOUR, MIN } from '../store.js';

export type Size = 'small' | 'medium' | 'large';
export type Plan = 'auto' | 'always';
/** What runs on a new machine: its own Firstmate, or only second mates of an existing one. */
export type Crew = 'first' | 'room';

export interface SizeSpec {
	label: string;
	vcpu: number;
	memoryGb: number;
	diskGb: number;
	fits: string;
	/** Dollars a month: auto-stop (with INCLUDED_HOURS) and always on. */
	monthly: Record<Plan, number>;
	/** Dollars per running hour past INCLUDED_HOURS on auto-stop. */
	extraHour: number;
}

export const SIZES: Record<Size, SizeSpec> = {
	small: { label: 'Small', vcpu: 2, memoryGb: 4, diskGb: 40, fits: 'One Firstmate and a couple of crew at a time.', monthly: { auto: 19, always: 49 }, extraHour: 0.08 },
	medium: { label: 'Medium', vcpu: 4, memoryGb: 8, diskGb: 60, fits: 'A busy Firstmate, or several second mates.', monthly: { auto: 59, always: 129 }, extraHour: 0.25 },
	large: { label: 'Large', vcpu: 8, memoryGb: 16, diskGb: 80, fits: 'Heavy builds and many crew in parallel.', monthly: { auto: 119, always: 249 }, extraHour: 0.5 }
};

export interface RegionSpec {
	label: string;
	where: string;
	/** Whether new machines can be made there yet. */
	open: boolean;
}

export const REGIONS: Record<string, RegionSpec> = {
	'us-east-1': { label: 'US East', where: 'N. Virginia', open: true },
	'eu-west-1': { label: 'Europe', where: 'Ireland', open: false },
	'eu-central-1': { label: 'Europe', where: 'Frankfurt', open: false }
};

/** Running hours a month an auto-stop plan includes. */
export const INCLUDED_HOURS = 200;
/** An auto-stop machine nothing has used for this long stops. */
export const IDLE_STOP = 4 * HOUR;
/** A machine whose connector reports CPU at least this busy (0–1) is in use, whoever is watching. */
export const IDLE_CPU = 0.05;
/** How long before an idle stop the machine's card warns about it. */
export const IDLE_WARN = 15 * MIN;

export const isSize = (v: unknown): v is Size => typeof v === 'string' && Object.hasOwn(SIZES, v);
export const isPlan = (v: unknown): v is Plan => v === 'auto' || v === 'always';
export const DEFAULT_REGION = 'us-east-1';

/** The month a time falls in, as 'YYYY-MM' (UTC): the meter's period. */
export const monthOf = (ms: number) => new Date(ms).toISOString().slice(0, 7);

/** The start of the month a time falls in (UTC). */
export function monthStart(ms: number): number {
	const d = new Date(ms);
	return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

/** The start of the month after the one a time falls in (UTC). */
export function monthEnd(ms: number): number {
	const d = new Date(ms);
	return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

/**
 * The share of `now`'s month a machine made at `from` and gone at `to` (null while it still exists)
 * lives through `until`: from 0 for one made and deleted within minutes to 1 for one there all month.
 */
export function monthShare(from: number, to: number | null, now: number, until = now): number {
	const start = monthStart(now);
	const end = monthEnd(now);
	const lived = Math.min(to ?? until, until, end) - Math.max(from, start);
	return Math.max(0, lived) / (end - start);
}

/**
 * What a month costs, in dollars: the monthly price for the share of the month the machine exists
 * (the whole month by default), plus an auto-stop machine's running hours past INCLUDED_HOURS.
 */
export function monthCost(size: Size, plan: Plan, hours: number, share = 1): number {
	const s = SIZES[size];
	if (plan === 'always') return s.monthly.always * share;
	return s.monthly.auto * share + Math.max(0, Math.ceil(hours) - INCLUDED_HOURS) * s.extraHour;
}

export const dollars = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
