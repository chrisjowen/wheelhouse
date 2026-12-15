import type { PageLoad } from './$types';
import { REVIEW_ID, type FleetPanel } from '$lib/fleetreview';

// The panel lives in the browser only: it is framed by the page under review and talks to it.
export const ssr = false;

/** A loopback origin (the recording proxy's), the only kind the panel talks to. */
const loopback = (raw: string | null): string | null => {
	const u = URL.parse(raw ?? '');
	return u &&
		u.protocol === 'http:' &&
		['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) &&
		u.origin === raw
		? u.origin
		: null;
};

/**
 * A fleet member's review's copy, relayed: the relay's host for one port, from the template
 * the captain's Wheelhouse names (`https://<label>-p{port}.<gateway>`), the only kind it talks to.
 */
const relayed = (raw: string | null, template: string | null): string | null => {
	const u = URL.parse(raw ?? '');
	if (!u || !template || u.origin !== raw) return null;
	const [head, tail] = template.split('{port}');
	if (!raw.startsWith(head) || !raw.endsWith(tail)) return null;
	return /^[1-9]\d{0,4}$/.test(raw.slice(head.length, raw.length - tail.length)) ? u.origin : null;
};

export const load: PageLoad = async ({ params, url, fetch }) => {
	const back = url.searchParams.get('back') ?? '';
	const base = {
		taskId: params.id,
		title: url.searchParams.get('title') || params.id,
		preview: url.searchParams.get('preview') ?? '',
		back:
			back.startsWith('/') && !back.startsWith('//') && !back.includes('\\')
				? back
				: `/tasks/${encodeURIComponent(params.id)}`
	};
	// A fleet member's review of the captain's preview: the same panel, submitting to the captain.
	const review = url.searchParams.get('review');
	if (review && REVIEW_ID.test(review)) {
		const r = await fetch(`/api/fleet/preview-reviews/${review}/panel`).catch(() => null);
		const fleetPanel = r?.ok ? ((await r.json()) as FleetPanel) : null;
		return {
			...base,
			from: fleetPanel ? relayed(url.searchParams.get('from'), fleetPanel.preview) : null,
			fleetPanel
		};
	}
	return {
		...base,
		from: loopback(url.searchParams.get('from')),
		fleetPanel: null as FleetPanel | null
	};
};
