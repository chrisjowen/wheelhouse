import { describe, expect, it } from 'vitest';
import { heardLine } from './fleetmembers';
import { parseHeardEvent, parseMemberTasks, parseShare } from './shipevents';

const ADA = { id: 'u-ada', name: 'Ada Lovelace', login: 'ada', mate: true };
const TASK = { id: 'fy-ship-events', title: 'Emit ship events', project: 'wheelhouse-cloud' };

describe('ship events heard from the fleet', () => {
	it('reads a PR raised, as Fleetyard puts it in comms', () => {
		const e = parseHeardEvent({
			cursor: 4128,
			topic: 'ships',
			kind: 'ship.pr.raised',
			at: 1797057578000,
			actor: ADA,
			body: {
				ship: { id: 'm-1', name: 'ada-mbp' },
				task: TASK,
				pr: {
					url: 'https://github.com/example/wheelhouse-cloud/pull/93',
					repo: 'example/wheelhouse-cloud',
					number: 93,
					title: 'feat: ship events'
				}
			}
		});
		expect(e).toMatchObject({
			cursor: 4128,
			member: { id: 'u-ada', name: 'Ada Lovelace' },
			ship: { name: 'ada-mbp' },
			task: TASK,
			pr: { number: 93, state: 'open' }
		});
		expect(heardLine(e!)).toMatchObject({
			kind: 'pr',
			says: 'raised wheelhouse-cloud #93 for “Emit ship events”',
			link: { url: 'https://github.com/example/wheelhouse-cloud/pull/93', local: false }
		});
	});

	it('keeps a preview on the member’s own computer marked as such', () => {
		const e = parseHeardEvent({
			cursor: 5,
			topic: 'ships',
			kind: 'ship.preview.ready',
			at: 1797057578000,
			actor: ADA,
			body: {
				task: TASK,
				item: { name: 'Preview', type: 'text/html', url: 'http://127.0.0.1:5173/', local: true }
			}
		});
		expect(heardLine(e!).link).toEqual({
			url: 'http://127.0.0.1:5173/',
			label: 'Preview',
			local: true
		});
	});

	it('leaves anything that is not a ship event alone', () => {
		expect(
			parseHeardEvent({ cursor: 1, topic: 'x', kind: 'post', at: 1, actor: ADA, body: {} })
		).toBeNull();
		expect(
			parseHeardEvent({
				cursor: 1,
				topic: 'x',
				kind: 'ship.task.step',
				at: 1,
				actor: ADA,
				body: {}
			})
		).toBeNull();
	});

	it('reads a member’s current tasks', () => {
		const [t] = parseMemberTasks([
			{
				task: TASK,
				ship: { id: 'm-1', name: 'ada-mbp' },
				step: 'Pull request',
				passage: ['Building', 'Validating', 'Pull request', 'Landed'],
				pr: { url: 'https://github.com/x/y/pull/1', repo: 'x/y', number: 1, state: 'merged' },
				items: [
					{
						kind: 'screenshot',
						name: 'a.png',
						type: 'image/png',
						url: 'http://127.0.0.1:1/a.png',
						local: true,
						at: 1
					}
				],
				dispatchedAt: 1797057578000,
				at: 1797057579000
			},
			{ task: {} }
		]);
		expect(t).toMatchObject({
			step: 'Pull request',
			pr: { state: 'merged' },
			items: [{ kind: 'screenshot', local: true }]
		});
		expect(t.passage).toHaveLength(4);
	});

	it('fills settings it doesn’t know from the defaults', () => {
		expect(parseShare({ on: false, groups: { prs: false, nonsense: 1 } })).toEqual({
			on: false,
			groups: { tasks: true, prs: false, screenshots: true, documents: true, previews: true }
		});
	});
});
