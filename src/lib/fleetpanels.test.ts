import { describe, expect, it } from 'vitest';
import { mateCard, mateTask, panelMate } from '../../tests/helpers/fleet-panels';
import {
	ageText,
	fleetPanelsOn,
	mateActivity,
	mateCounts,
	mateHref,
	mateStatus,
	mateTaskList,
	mateWhere,
	pressingDecision,
	taskStatus
} from './fleetpanels';

const NOW = Date.parse('2026-12-05T06:00:00.000Z');

describe('Fleet panels', () => {
	it('reads the flag from the page data, off unless it is on', () => {
		expect(fleetPanelsOn({ features: { fleetPanels: true } })).toBe(true);
		expect(fleetPanelsOn({ features: { fleetPanels: false } })).toBe(false);
		expect(fleetPanelsOn({ features: {} })).toBe(false);
		expect(fleetPanelsOn(null)).toBe(false);
	});

	it('puts a second mate’s state in one pill: offline, unread, its question, then online', () => {
		const offline = panelMate('a', {
			health: { ...panelMate('a').health, online: 'offline', text: 'Offline' }
		});
		expect(mateStatus(offline)).toEqual({ tone: 'idle', text: 'Offline' });
		expect(mateStatus(panelMate('b', { tone: 'trouble' }))).toEqual({
			tone: 'trouble',
			text: 'Not read'
		});
		expect(mateStatus(panelMate('c', { captainDecisions: 1, tone: 'captain' }))).toEqual({
			tone: 'need',
			text: 'Needs you'
		});
		expect(mateStatus(panelMate('d'))).toEqual({ tone: 'ok', text: 'Online' });
	});

	it('counts work in flight and queued, and the questions waiting on the captain', () => {
		const mates = [
			panelMate('a', { inFlight: [mateTask('t1'), mateTask('t2')], captainDecisions: 1 }),
			panelMate('b', { inFlight: [mateTask('t3')], queued: [mateTask('t4')] })
		];
		expect(mateCounts(mates)).toEqual({ inFlight: 3, queued: 1, needsYou: 1 });
		expect(mateCounts([])).toEqual({ inFlight: 0, queued: 0, needsYou: 0 });
	});

	it('puts first the oldest question a second mate escalated that still waits on the captain', () => {
		const firstmates = mateCard('docket', 'theirs', { owner: 'firstmate' });
		const talking = mateCard('docket', 'talking', { following: '2026-12-05T02:00:00.000Z' });
		const own = { ...mateCard('docket', 'own'), secondMate: null };
		const hosting = mateCard('hosting', 'certs');
		const docket = mateCard('docket', 'account-model');
		const cards = [firstmates, talking, own, hosting, docket];
		expect(pressingDecision(cards, NOW)?.id).toBe('hosting:certs');
		expect(pressingDecision(cards, NOW, 'docket')?.id).toBe('docket:account-model');
		expect(pressingDecision(cards, NOW, 'shipwright')).toBeNull();
		const answered = mateCard('hosting', 'certs', {
			sent: {
				choice: 'approve',
				picks: null,
				note: null,
				at: new Date(NOW - 1000).toISOString(),
				delivery: 'delivered',
				detail: null,
				requestId: 'r'
			}
		});
		expect(pressingDecision([answered, docket], NOW)?.id).toBe('docket:account-model');
	});

	it('lists a second mate’s tasks in flight first, then queued, then landed, up to the limit', () => {
		const m = panelMate('a', {
			inFlight: [mateTask('w', { status: 'needs-decision', statusLabel: 'Needs your decision' })],
			queued: [mateTask('q', { status: 'queued', statusLabel: 'Queued' })],
			landed: [mateTask('l1', { status: 'landed', statusLabel: 'Landed' }), mateTask('l2')]
		});
		const list = mateTaskList(m, 3);
		expect(list.map((t) => `${t.lane}:${t.task.id}`)).toEqual([
			'inFlight:w',
			'queued:q',
			'landed:l1'
		]);
		expect(taskStatus(list[0].task, list[0].lane)).toEqual({
			tone: 'need',
			text: 'Needs your decision'
		});
		expect(
			taskStatus(mateTask('b', { status: 'blocked', statusLabel: 'Blocked' }), 'inFlight').tone
		).toBe('trouble');
		expect(taskStatus(list[2].task, 'landed').tone).toBe('idle');
	});

	it('says where a second mate runs and links its own page', () => {
		expect(mateWhere(panelMate('a'))).toBe('This computer');
		expect(mateWhere(panelMate('b', { where: 'remote', host: 'tokyo-box' }))).toBe('tokyo-box');
		expect(
			mateWhere(
				panelMate('c', {
					where: 'remote',
					host: 'fy-mate-demo',
					link: { via: 'fleetyard', machine: 'mate-demo', status: null }
				})
			)
		).toBe('mate-demo · via the gateway');
		expect(mateHref('docket two')).toBe('/second-mates/docket%20two');
	});

	it('tells a second mate’s doings newest first, with their age', () => {
		const m = panelMate('a', {
			lastReport: { text: 'Opened PR #106', ageSeconds: 47 * 60 },
			landed: [
				mateTask('102', { title: 'Privacy pages', completedOn: '2026-12-05T02:00:00.000Z' })
			],
			inFlight: [
				mateTask('106', {
					title: 'Connections',
					statusLabel: 'Working',
					since: '2026-12-05T04:00:00.000Z'
				})
			]
		});
		expect(mateActivity(m, NOW)).toEqual([
			{ at: NOW - 47 * 60 * 1000, when: '47 min ago', text: 'Opened PR #106' },
			{
				at: Date.parse('2026-12-05T04:00:00.000Z'),
				when: '2 h ago',
				text: 'Working: 106 (Connections)'
			},
			{
				at: Date.parse('2026-12-05T02:00:00.000Z'),
				when: '4 h ago',
				text: 'Landed 102 (Privacy pages)'
			}
		]);
		expect(ageText(null)).toBeNull();
		expect(ageText(30)).toBe('just now');
		expect(ageText(3 * 86400)).toBe('3 d ago');
	});
});
