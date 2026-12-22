/** Fleetyard's `<request>` as its contract shows it (`fleetyard-review-requests.v1`), for the review loop's tests. */
export const request = (over: Record<string, unknown> = {}) => ({
	id: 'rrq_4kx9tqa2mn7w',
	fleet: { slug: 'tidewater', name: 'Tidewater crew' },
	state: 'verdict',
	closedReason: null,
	pr: {
		repo: 'tidewater/web',
		number: 482,
		url: 'https://github.com/tidewater/web/pull/482',
		title: 'Booking page: clearer totals',
		summary: null,
		add: 120,
		del: 14,
		files: 6,
		head: 'fm/booking-totals',
		base: 'dev'
	},
	requester: { id: 'u-chris', name: 'Chris Owen', login: 'chris' },
	ship: { id: 'd-1', name: 'chris-mbp' },
	to: { anyone: true },
	reviewer: { id: 'u-priya', name: 'Priya Shah', login: 'priya' },
	note: 'Mostly the totals logic; ignore the CSS.',
	firstPass: { notes: 7, at: 1797312000000 },
	verdict: {
		verdict: 'changes',
		summary: 'Totals logic is right; rounding is off for multi-night stays.',
		notes: [
			{ body: 'Round once, after summing nights.', path: 'src/booking/total.ts', line: 42 },
			{ body: 'Nit: rename `t` to `total`.' }
		],
		github: {
			posted: true,
			url: 'https://github.com/tidewater/web/pull/482#pullrequestreview-123'
		},
		at: 1797312402000
	},
	applied: null,
	topic: '0b5c6a8e-1d2f-4a3b-9c8d-7e6f5a4b3c2d',
	url: 'https://gateway.example.net/fleets/tidewater/review-requests/rrq_4kx9tqa2mn7w',
	yours: true,
	reviewing: false,
	createdAt: 1797311848000,
	acceptedAt: 1797311901000,
	verdictAt: 1797312402000,
	appliedAt: null,
	closedAt: null,
	updatedAt: 1797312402000,
	...over
});
