import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));
const { closedPreviews, undo, CLOSED_PREVIEWS_KEY } = await import('./dismiss.svelte');

afterEach(() => undo.close());

describe('closing a preview', () => {
	it('remembers it in this browser, and Undo opens it again', () => {
		closedPreviews.set('task:t1', true);
		undo.show('Closed the preview of t1', () => closedPreviews.set('task:t1', false));
		expect(closedPreviews.has('task:t1')).toBe(true);
		expect(JSON.parse(localStorage.getItem(CLOSED_PREVIEWS_KEY)!)).toEqual(['task:t1']);
		undo.take();
		expect(closedPreviews.has('task:t1')).toBe(false);
		expect(undo.current).toBeNull();
		expect(JSON.parse(localStorage.getItem(CLOSED_PREVIEWS_KEY)!)).toEqual([]);
	});
});
