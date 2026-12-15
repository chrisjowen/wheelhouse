import { readFileSync } from 'node:fs';
import path from 'node:path';
import { flushSync, mount, unmount } from 'svelte';
import { compile } from 'svelte/compiler';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
	CREW_SCHEMA,
	foldCrew,
	parseCrewEvent,
	type CrewEvent,
	type CrewReport
} from '$lib/crewstructure';
import CrewLanes from './CrewLanes.svelte';
import scout from './fixtures/scout-crew.json';

/** The crew card with a real scout's crew: a worker and 10 helpers, none of which used a skill. */

const events = scout.events.map(parseCrewEvent).filter((e): e is CrewEvent => e !== null);
const report: CrewReport = {
	schema: CREW_SCHEMA,
	fold: foldCrew(events),
	activity: {},
	live: true,
	until: scout.until
};

// The card's own styles, unscoped, so the simulated browser can compute them.
beforeAll(() => {
	const file = path.resolve('src/lib/components/wh/timeline/CrewLanes.svelte');
	const { css } = compile(readFileSync(file, 'utf8'), { css: 'external', filename: file });
	const style = document.createElement('style');
	style.textContent = css!.code
		.replace(/:where\(\.svelte-[\w-]+\)/g, '')
		.replace(/\.svelte-[\w-]+/g, '');
	document.head.append(style);
});

let app: ReturnType<typeof mount> | null = null;
afterEach(() => {
	if (app) unmount(app);
	app = null;
	document.body.innerHTML = '';
	delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
});

/** Mounts the card as wide as `width` (the simulated browser lays nothing out). */
function card(width: number) {
	Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
		configurable: true,
		get() {
			return (this as HTMLElement).classList.contains('ccard') ? width : 0;
		}
	});
	app = mount(CrewLanes, {
		target: document.body,
		props: { report, at: new Date(events[0].at).toISOString() }
	});
	flushSync();
	return document.querySelector<HTMLElement>('[data-entry="crew"]')!;
}

const px = (v: string) => Number.parseFloat(v) || 0;

describe('the crew card', () => {
	it('folds the real crew', () => {
		expect(events).toHaveLength(scout.events.length);
		expect(report.fold.agents).toHaveLength(11);
		expect(report.fold.agents.every((a) => a.skills.length === 0)).toBe(true);
	});

	it('draws a lane for each agent at a task panel’s width, with room for its label', () => {
		const el = card(465);
		expect(el.querySelector('.clist')).toBeNull();
		const lanes = el.querySelector<HTMLElement>('.lanes')!;
		const rows = [...el.querySelectorAll<HTMLElement>('.lane')];
		expect(rows.map((r) => r.dataset.agent)).toEqual(report.fold.agents.map((a) => a.id));
		expect(rows[1].querySelector('.nm')?.textContent).toBe('Audit questions slice 0');
		expect(rows[1].querySelector('.s')?.textContent).toBe('general-purpose · helper');
		expect(rows[1].querySelectorAll('.bar.ok')).toHaveLength(1);
		expect(el.querySelectorAll('.edge.handoff')).toHaveLength(10);
		expect(el.querySelectorAll('.edge.result')).toHaveLength(9);
		expect(el.querySelector('.legend')).not.toBeNull();

		// The label's two lines fit inside the lane, so no name runs into the next lane. Its
		// lines set their own heights: the app's inherited 1.5 made them 44px in a 34px lane.
		const h = px(lanes.style.getPropertyValue('--h'));
		const label = rows[1].querySelector<HTMLElement>('.llbl')!;
		const ls = getComputedStyle(label);
		const need =
			px(ls.paddingTop) +
			px(getComputedStyle(label.querySelector('.n')!).lineHeight) +
			px(ls.rowGap || ls.gap) +
			px(getComputedStyle(label.querySelector('.s')!).lineHeight) +
			px(ls.paddingBottom);
		expect(need).toBeGreaterThan(30);
		expect(h).toBeGreaterThanOrEqual(need);
		expect(ls.overflow).toBe('hidden');
	});

	it('becomes a nested list only on a phone-narrow card', () => {
		expect(card(420).querySelector('.lanes')).not.toBeNull();
		unmount(app!);
		app = null;
		document.body.innerHTML = '';
		const el = card(360);
		expect(el.querySelector('.lanes')).toBeNull();
		const items = [...el.querySelectorAll<HTMLElement>('.clist > li')];
		expect(items).toHaveLength(11);
		expect(items[0].querySelectorAll('.mk.handoff')).toHaveLength(10);
		expect(items[1].querySelectorAll('.mk.result')).toHaveLength(1);
		expect(el.querySelector('.legend')).toBeNull();
	});
});
