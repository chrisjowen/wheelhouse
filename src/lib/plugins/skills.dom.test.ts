import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountElement, type PluginHost } from './elements';
import type { SlotEntry } from './types';

/** The bundled Skills plugin's elements: its page, and a task's Skills tab. */

const BUNDLE = pathToFileURL(path.resolve('plugins/skills/wheelhouse/ui/index.js')).href;

const entry = (o: Partial<SlotEntry> = {}): SlotEntry => ({
	key: 'skills/skills',
	slot: 'nav.page',
	pluginId: 'skills',
	contributionId: 'skills',
	title: 'Skills',
	order: 500,
	step: null,
	projectId: null,
	render: { element: 'skills-page' },
	ui: BUNDLE,
	badge: null,
	content: { available: true, value: null, source: 'a test', observedAt: null },
	...o
});

const roles = [
	{ id: 'firstmate', name: 'Firstmate', hint: 'its own session', setting: 'notFirstmate' },
	{ id: 'scout', name: 'Worker · scout', hint: 'researches and reports', setting: 'notScout' }
];
const skill = (name: string, o: object = {}) => ({
	name,
	description: `${name} does a thing.`,
	invocable: true,
	excerpt: '',
	source: 'yours',
	plugin: null,
	pluginOn: null,
	project: null,
	harnesses: ['claude'],
	places: [{ file: `~/.claude/skills/${name}/SKILL.md`, harnesses: ['claude'] }],
	uses30: 0,
	seen30: 0,
	inferred30: 0,
	last: null,
	spark: Array(12).fill(0),
	tasks: [],
	...o
});
const page = {
	at: Date.now(),
	reading: false,
	harnesses: [{ id: 'claude', name: 'Claude Code', short: 'CC' }],
	roles,
	settings: { off: ['grilling'], not: { firstmate: [], scout: ['tdd'] } },
	skills: [skill('research', { uses30: 2, seen30: 2 }), skill('tdd'), skill('grilling')],
	unknown: [],
	usage: {
		uses30: 2,
		inferred30: 0,
		typed30: 0,
		tasksRead: 1,
		tasksWithUses: 1,
		firstmateUses: 0,
		byRole: [{ role: 'scout', tasks: 1, given: 1, used: 2, usedGiven: 1 }],
		usedNotGiven: [{ skill: 'tdd', role: 'scout', tasks: 1 }],
		byHarness: [{ harness: 'claude', tasks: 1, uses: 2, read: true }]
	}
};

afterEach(() => {
	document.body.innerHTML = '';
});

async function mountPage(saveSettings: PluginHost['saveSettings']) {
	const host = document.createElement('div');
	document.body.append(host);
	const el = await mountElement(host, {
		tag: 'skills-page',
		ui: BUNDLE,
		data: page,
		entry: entry(),
		host: { pluginId: 'skills', saveSettings } as unknown as PluginHost
	});
	return el.shadowRoot!;
}

describe('the Skills page', () => {
	it('lists the catalogue, and turning a skill off saves the crew’s off list', async () => {
		const saveSettings = vi.fn(async () => ({ ok: true as const }));
		const root = await mountPage(saveSettings);
		expect(root.textContent).toContain('research does a thing.');
		expect(root.textContent).toContain('Off for the crew');
		const off = root.querySelector<HTMLButtonElement>('[aria-label="Turn off research"]')!;
		off.click();
		expect(saveSettings).toHaveBeenCalledWith({ off: 'grilling, research' });
		await vi.waitFor(() => expect(root.textContent).toContain('research is off for the crew.'));
	});

	it('gives a role a skill it used but was not given, and says why a save failed', async () => {
		const saveSettings = vi.fn(async () => ({ ok: false as const, error: 'No such setting.' }));
		const root = await mountPage(saveSettings);
		[...root.querySelectorAll<HTMLButtonElement>('.tab')]
			.find((b) => b.textContent === 'Usage')!
			.click();
		[...root.querySelectorAll<HTMLButtonElement>('button')]
			.find((b) => b.textContent === 'Give it')!
			.click();
		expect(saveSettings).toHaveBeenCalledWith({ notScout: '' });
		await vi.waitFor(() => expect(root.textContent).toContain('No such setting.'));
	});
});

describe('a task’s Skills tab', () => {
	it('shows each use on its step, by agent, and what was used but not given', async () => {
		const host = document.createElement('div');
		document.body.append(host);
		const at = Date.UTC(2026, 11, 14, 10, 0);
		const el = await mountElement(host, {
			tag: 'skills-task',
			ui: BUNDLE,
			data: {
				task: { id: 'lumen-dark', title: 'Dark mode' },
				harness: 'claude',
				harnessName: 'Claude Code',
				readable: true,
				sessions: 1,
				role: { id: 'scout', name: 'Worker · scout' },
				steps: [{ at: at + 60_000, state: 'working', label: 'setup done' }],
				start: at,
				end: at + 600_000,
				agents: [
					{ id: 'main', label: 'Worker', description: null, uses: 1 },
					{ id: 'a1', label: 'Explore', description: 'Find the styles', uses: 1 }
				],
				uses: [
					{
						at: at + 120_000,
						skill: 'research',
						via: 'invoked',
						agent: 'main',
						step: 0,
						given: true,
						known: true
					},
					{
						at: at + 180_000,
						skill: 'tdd',
						via: 'read',
						agent: 'a1',
						step: 0,
						given: false,
						known: true
					}
				],
				given: 1,
				usedGiven: 1,
				usedNotGiven: ['tdd'],
				givenNotUsed: []
			},
			entry: entry({
				slot: 'task.section',
				contributionId: 'task',
				render: { element: 'skills-task' }
			})
		});
		const text = el.shadowRoot!.textContent!;
		expect(text).toContain('setup done');
		expect(text).toContain('Find the styles');
		expect(text).toContain('Inferred · read SKILL.md');
		expect(text).toContain('Not given');
		expect(text).toContain('Every given skill was used.');

		el.data = { harness: 'codex', harnessName: 'Codex', readable: false };
		expect(el.shadowRoot!.textContent).toContain('This task’s worker ran on Codex.');
	});
});
