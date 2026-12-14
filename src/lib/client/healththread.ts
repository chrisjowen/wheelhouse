import { live } from './live.svelte';
import { SESSION_HEADER } from './messages';

/**
 * Tidying the chat's Health thread (lib/chat/health.ts): clearing it, showing
 * it all again, or dismissing one finding, kept by Soundings so every device
 * shows the same. Shown at once; Soundings' own update follows on the event
 * stream, and a refused change is undone.
 */
type Action =
	{ action: 'clear-thread' | 'unclear-thread' } | { action: 'dismiss' | 'undismiss'; id: string };

/** How the thread was last tidied, whatever an older page's state left out. */
export const healthTidy = () => ({
	clearedAt: live.soundings.clearedAt ?? null,
	dismissed: live.soundings.dismissed ?? []
});

export async function tidyHealth(body: Action, token: string): Promise<boolean> {
	const before = live.soundings;
	const tidy = healthTidy();
	if (!('id' in body))
		tidy.clearedAt = body.action === 'clear-thread' ? new Date().toISOString() : null;
	else
		tidy.dismissed =
			body.action === 'dismiss'
				? [...new Set([...tidy.dismissed, body.id])]
				: tidy.dismissed.filter((d) => d !== body.id);
	live.soundings = { ...before, ...tidy };
	try {
		const res = await fetch('/api/soundings', {
			method: 'POST',
			headers: { 'content-type': 'application/json', [SESSION_HEADER]: token },
			body: JSON.stringify(body)
		});
		if (res.ok) return true;
	} catch {
		// the server could not be reached
	}
	if (live.soundings.clearedAt === tidy.clearedAt && live.soundings.dismissed === tidy.dismissed)
		live.soundings = before;
	return false;
}
