import type { RequestEvent } from '@sveltejs/kit';
import { describe, expect, it } from 'vitest';
import { decisionsMoved, harbourMoved, oldTaskLink, taskPageMoved } from './oldlinks';

function event(path: string, init: { method?: string; accept?: string; data?: boolean } = {}) {
	const url = new URL(`http://127.0.0.1:4310${path}`);
	const headers = new Headers({ accept: init.accept ?? 'text/html,application/xhtml+xml' });
	return {
		request: new Request(url, { method: init.method ?? 'GET', headers }),
		url,
		isDataRequest: init.data ?? false
	} as unknown as RequestEvent;
}

const u = (p: string) => new URL(`http://127.0.0.1:4310${p}`);

describe('pages folded into the home page', () => {
	it('opens a task’s page as the home page focused on it, on the tab its link named', () => {
		expect(taskPageMoved('search', u('/tasks/search'))).toBe('/?task=search');
		expect(taskPageMoved('a/b', u('/tasks/a%2Fb?tab=changes'))).toBe('/?task=a%2Fb&tab=changes');
		expect(taskPageMoved('s', u('/tasks/s?full=1'))).toBe('/?task=s&tab=preview');
	});

	it('sends the Harbour to the home page, a project’s board to its own page', () => {
		expect(harbourMoved(u('/harbour'))).toBe('/');
		expect(harbourMoved(u('/harbour?view=radar'))).toBe('/');
		expect(harbourMoved(u('/harbour?task=search'))).toBe('/?task=search');
		expect(harbourMoved(u('/harbour?project=lumen'))).toBe('/projects/lumen');
	});

	it('sends the Decisions page to its call in the chat, else the task, else the home page', () => {
		expect(decisionsMoved(u('/inbox?d=upload%3Acaptain-hold'))).toBe(
			'/?decision=upload%3Acaptain-hold'
		);
		expect(decisionsMoved(u('/inbox?task=share%40mate-1'))).toBe('/?task=share%40mate-1');
		expect(decisionsMoved(u('/inbox?project=lumen'))).toBe('/');
	});
});

describe('oldTaskLink', () => {
	it('sends a page opened with a task in its address to the home page focused on it', () => {
		expect(oldTaskLink(event('/projects/lumen?task=search'))).toBe('/?task=search');
		expect(oldTaskLink(event('/documents?task=a%2Fb'))).toBe('/?task=a%2Fb');
	});

	it('leaves the home page, the API, plugins, folded pages and other requests alone', () => {
		expect(oldTaskLink(event('/?task=search'))).toBeNull();
		expect(oldTaskLink(event('/documents'))).toBeNull();
		expect(oldTaskLink(event('/api/slots?task=wh-1'))).toBeNull();
		expect(oldTaskLink(event('/plugins/review/state?task=wh-1'))).toBeNull();
		expect(oldTaskLink(event('/tasks/wh-1?task=wh-2'))).toBeNull();
		expect(oldTaskLink(event('/documents?task=a', { accept: 'application/json' }))).toBeNull();
		expect(oldTaskLink(event('/documents?task=a', { data: true }))).toBeNull();
		expect(oldTaskLink(event('/documents?task=a', { method: 'POST' }))).toBeNull();
	});
});
