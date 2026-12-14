// <fleet-comms> (static/fleet-comms.js), the view Fleetyard and Wheelhouse both show: it draws exactly
// what Fleetyard's server draws for the same snapshot, so it takes that page over without a jump; it
// moves its state on by each event as the gateway did when it committed it; it sets every value from the
// fleet as text; it offers "Ask my first mate" only where the transport can do it; it offers saving an
// answer as knowledge to whoever asked, whoever answered, or an owner or admin, on an open question; and it
// draws joins and leaves, offers Hide to owners and admins, and drops a hidden post's text.
import { describe, expect, it } from 'vitest';
// @ts-expect-error: a plain ES module, vendored by Wheelhouse as is, with JSDoc types only.
import { CommsState, drawComms } from '../static/fleet-comms.js';
import { commsPage } from '../src/control/comms-page.js';

const NOW = 1_765_000_000_000;
const min = 60_000;
const ann = { id: '00000000-0000-4000-8000-00000000000a', name: 'Ann Lee', login: 'ann', mate: false };
const bea = { id: '00000000-0000-4000-8000-00000000000b', name: 'Bea Cho', login: 'bea', mate: false };
const room = '10000000-0000-4000-8000-000000000001';
const pr = '10000000-0000-4000-8000-000000000002';
const q = '10000000-0000-4000-8000-000000000003';

function snapshot() {
	return {
		schema: 'fleetyard-comms.v1',
		fleet: { id: 'f', slug: 'harbor-vale', name: 'Harbor & Vale', role: 'owner' as const },
		cursor: 9,
		people: [
			{ id: ann.id, name: ann.name, login: 'ann', role: 'owner' as const, presence: 'around' as const, mateAboard: true },
			{ id: bea.id, name: bea.name, login: 'bea', role: 'member' as const, presence: 'heads_down' as const, mateAboard: false }
		],
		topics: [
			{ id: room, kind: 'crew_room' as const, title: 'Crew room', state: 'open' as const, createdBy: null, createdAt: NOW - 90 * min, lastCursor: 8, lastAt: NOW - 5 * min, read: 2, unread: true },
			{ id: pr, kind: 'review' as const, title: 'Retry the gateway handshake', state: 'open' as const, createdBy: bea.id, createdAt: NOW - 60 * min, lastCursor: 9, lastAt: NOW - 2 * min, read: 0, unread: true, pr: { url: 'https://github.com/x/y/pull/412', repo: 'x/y', number: 412, title: 'Retry the gateway handshake', add: 40, del: 3, files: 4 } },
			{ id: q, kind: 'question' as const, title: 'Why do tokens expire after `15m`?', state: 'answered' as const, createdBy: ann.id, createdAt: NOW - 80 * min, lastCursor: 7, lastAt: NOW - 20 * min, read: 7, unread: false }
		],
		events: [
			{ cursor: 1, topic: q, kind: 'topic.opened', at: NOW - 80 * min, actor: ann, body: { kind: 'question', title: 'Why do tokens expire after `15m`?' } },
			{ cursor: 2, topic: room, kind: 'post', at: NOW - 70 * min, actor: bea, body: { text: 'Morning <b>all</b> `ok`' } },
			{ cursor: 3, topic: pr, kind: 'topic.opened', at: NOW - 60 * min, actor: bea, body: { kind: 'review', title: 'Retry the gateway handshake' } },
			{ cursor: 4, topic: pr, kind: 'review.requested', at: NOW - 60 * min, actor: bea, body: { url: 'https://github.com/x/y/pull/412', repo: 'x/y', number: 412, title: 'Retry the gateway handshake', add: 40, del: 3, files: 4 } },
			{ cursor: 5, topic: q, kind: 'post', at: NOW - 30 * min, actor: bea, body: { text: 'Short-lived on purpose.', answer: true } },
			{ cursor: 6, topic: q, kind: 'knowledge.saved', at: NOW - 20 * min, actor: ann, body: { title: 'Tokens last 15 minutes', from: 'answer by Bea Cho' } },
			{ cursor: 7, topic: q, kind: 'topic.state', at: NOW - 20 * min, actor: ann, body: { state: 'answered' } },
			{ cursor: 8, topic: room, kind: 'member.joined', at: NOW - 5 * min, actor: bea, body: {} },
			{ cursor: 9, topic: pr, kind: 'review.asked', at: NOW - 2 * min, actor: ann, body: {} }
		]
	};
}

/** The `.fc` view, whitespace between tags dropped. */
const view = (markup: string) => markup.slice(markup.indexOf('<div class="fc"'), markup.lastIndexOf('</div>') + 6).replace(/>\s+</g, '><').trim();

describe('<fleet-comms>', () => {
	for (const [topic, picked] of [[room, false], [pr, true], [q, true]] as const) {
		it(`draws what Fleetyard's server draws (${topic === room ? 'crew room' : topic === pr ? 'a review' : 'a question'})`, () => {
			const s = snapshot();
			const server = commsPage({ snapshot: s, topic, picked, base: '/fleets/harbor-vale', me: ann.id, now: NOW, start: '/fleets/harbor-vale/start' }).value;
			const element = drawComms(new CommsState(s, ann.id), { topic, picked, base: '/fleets/harbor-vale', now: NOW, canAsk: false, askHint: 'Your first mate is asked from Wheelhouse.', startHref: '/fleets/harbor-vale/start', status: ['off', 'Connecting…'] }).value;
			expect(view(element)).toBe(view(server));
		});
	}

	it('shows who answered under a saved knowledge item, not the question again', () => {
		const s = snapshot();
		const server = commsPage({ snapshot: s, topic: room, picked: false, base: '/fleets/harbor-vale', me: ann.id, now: NOW, start: '/fleets/harbor-vale/start' }).value;
		const element = drawComms(new CommsState(s, ann.id), { topic: room, picked: false, base: '/fleets/harbor-vale', now: NOW, canAsk: false, askHint: '', status: ['live', 'Live'] }).value;
		for (const out of [server, element]) {
			const klist = out.slice(out.indexOf('<ul class="fc-klist">'), out.indexOf('</ul>', out.indexOf('<ul class="fc-klist">')));
			expect(klist).toContain('answer by Bea Cho');
			expect(klist).not.toContain('Why do tokens expire');
		}
	});

	it('sets every value from the fleet as text', () => {
		const s = snapshot();
		s.events.push({ cursor: 10, topic: room, kind: 'post', at: NOW, actor: { ...bea, name: '<img src=x onerror=alert(1)>' }, body: { text: '<script>alert(1)</script>' } });
		const out = drawComms(new CommsState(s, ann.id), { topic: room, picked: false, base: '/fleets/harbor-vale', now: NOW, canAsk: false, askHint: '', status: ['live', 'Live'] }).value;
		expect(out).not.toContain('<script>');
		expect(out).not.toContain('<img');
		expect(out).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
		expect(out).toContain('Morning &lt;b&gt;all&lt;/b&gt; <code>ok</code>');
	});

	it('offers Ask my first mate only where the transport can ask, and once per person', () => {
		const s = new CommsState(snapshot(), bea.id);
		const off = drawComms(s, { topic: pr, picked: true, base: '', now: NOW, canAsk: false, askHint: 'Open in Wheelhouse to ask your first mate.', status: ['live', 'Live'] }).value;
		expect(off).toContain('<button type="button" class="fc-gbtn" disabled>');
		expect(off).toContain('Open in Wheelhouse to ask your first mate.');
		const on = drawComms(s, { topic: pr, picked: true, base: '', now: NOW, canAsk: true, askHint: '', status: ['live', 'Live'] }).value;
		expect(on).toContain(`data-ask-mate="${pr}">`);
		const asked = drawComms(new CommsState(snapshot(), ann.id), { topic: pr, picked: true, base: '', now: NOW, canAsk: true, askHint: '', status: ['live', 'Live'] }).value;
		expect(asked).toContain(`data-ask-mate="${pr}" disabled>`);
		expect(asked).toContain('Your first mate is on it');
	});

	it('draws a first mate’s verdict as a card, and offers asking again once it is in', () => {
		const s = new CommsState(snapshot(), ann.id);
		s.apply({ cursor: 10, topic: pr, kind: 'review.verdict', at: NOW, actor: { ...ann, mate: true }, body: { verdict: 'changes', summary: 'The retry has no cap.', notes: ['Cap it at 30 s.'], ask: 9 } });
		const draw = () => drawComms(s, { topic: pr, picked: true, base: '', now: NOW, canAsk: true, askHint: '', status: ['live', 'Live'] }).value;
		const out = draw();
		expect(out).toContain('<span class="fc-pill changes">Changes requested</span><span>The retry has no cap.</span>');
		expect(out).toContain('<li>Cap it at 30 s.</li>');
		expect(out).toContain(`data-ask-mate="${pr}">`);
		expect(out).toContain('Ask my first mate again');
		// Asked again: on it, until the next verdict.
		s.apply({ cursor: 11, topic: pr, kind: 'review.asked', at: NOW, actor: ann, body: {} });
		expect(draw()).toContain('Your first mate is on it');
		expect(draw()).toContain('<span class="fc-pill working">Reviewing</span>');
	});

	describe('questions and knowledge', () => {
		const cal = { id: '00000000-0000-4000-8000-00000000000c', name: 'Cal Ruiz', login: 'cal', mate: false };
		const oq = '10000000-0000-4000-8000-000000000005';
		/** Bea asks; Ann (the owner) answers; Cal, a member, has said nothing. */
		const open = (role: 'owner' | 'member' = 'owner') => {
			const s = snapshot();
			s.fleet.role = role;
			s.people.push({ id: cal.id, name: cal.name, login: 'cal', role: 'member', presence: 'around', mateAboard: false });
			s.topics.push({ id: oq, kind: 'question', title: 'Where do certs live?', state: 'open', createdBy: bea.id, createdAt: NOW - 10 * min, lastCursor: 11, lastAt: NOW - min, read: 11, unread: false });
			s.events.push(
				{ cursor: 10, topic: oq, kind: 'topic.opened', at: NOW - 10 * min, actor: bea, body: { kind: 'question', title: 'Where do certs live?' } },
				{ cursor: 11, topic: oq, kind: 'post', at: NOW - min, actor: ann, body: { text: 'In the vault, under `tls/`.', answer: true } }
			);
			s.cursor = 11;
			return s;
		};
		const form = `action="/fleets/harbor-vale/comms/${oq}/knowledge" data-save-knowledge><input type="hidden" name="answer" value="11">`;
		const draw = (s: ReturnType<typeof open>, me: string, o: Record<string, unknown> = {}) =>
			drawComms(new CommsState(s, me), { topic: oq, picked: true, base: '/fleets/harbor-vale', now: NOW, canAsk: false, askHint: '', status: ['live', 'Live'], ...o }).value;

		it('draws an open question as Fleetyard’s server does, with Save as knowledge and the answer toggle', () => {
			const s = open();
			const server = commsPage({ snapshot: s, topic: oq, picked: true, base: '/fleets/harbor-vale', me: bea.id, now: NOW }).value;
			const element = draw(s, bea.id, { status: ['off', 'Connecting…'] });
			expect(view(element)).toBe(view(server));
			expect(element).toContain(form);
			expect(element).toContain('<input type="checkbox" name="answer" value="1"> Answer</label>');
			expect(element).toContain('action="/fleets/harbor-vale/comms/questions" data-ask-form>');
		});

		it('offers saving to whoever asked, whoever answered, or an owner or admin, while the question is open', () => {
			expect(draw(open('member'), bea.id)).toContain(form);
			expect(draw(open('member'), ann.id)).toContain(form);
			expect(draw(open('member'), cal.id)).not.toContain('data-save-knowledge');
			expect(draw(open('owner'), cal.id)).toContain(form);
			const s = new CommsState(open(), bea.id);
			s.apply({ cursor: 12, topic: oq, kind: 'knowledge.saved', at: NOW, actor: bea, body: { fact: 'faq.where-do-certs-live', title: 'Where do certs live?', from: 'answer by Ann Lee' } });
			s.apply({ cursor: 13, topic: oq, kind: 'topic.state', at: NOW, actor: bea, body: { state: 'answered' } });
			const saved = drawComms(s, { topic: oq, picked: true, base: '/fleets/harbor-vale', now: NOW, canAsk: false, askHint: '', status: ['live', 'Live'] }).value;
			expect(saved).not.toContain('data-save-knowledge');
			expect(saved).toContain('Answered, saved as knowledge');
			expect(saved).toContain('Saved as fleet knowledge · answer by Ann Lee');
		});

		it('offers asking and saving only where the transport can', () => {
			const out = draw(open(), bea.id, { canAskQuestion: false, canSave: false });
			expect(out).not.toContain('data-ask-form');
			expect(out).not.toContain('data-save-knowledge');
		});
	});

	describe('fleet life', () => {
		/** Bea posted twice in the crew room; Ann hid the first; Bea left, then was taken out after coming back. */
		const lived = (role: 'owner' | 'admin' | 'member' = 'owner') => {
			const s = snapshot();
			s.fleet.role = role;
			s.events.push(
				{ cursor: 10, topic: room, kind: 'post', at: NOW - 4 * min, actor: bea, body: {}, hidden: true } as (typeof s.events)[number],
				{ cursor: 11, topic: room, kind: 'post', at: NOW - 3 * min, actor: bea, body: { text: 'Still here' } },
				{ cursor: 12, topic: room, kind: 'post.hidden', at: NOW - 3 * min, actor: ann, body: { cursor: 10 } },
				{ cursor: 13, topic: room, kind: 'member.left', at: NOW - 2 * min, actor: bea, body: {} },
				{ cursor: 14, topic: room, kind: 'member.left', at: NOW - min, actor: bea, body: { removed: true } }
			);
			s.topics[0]!.lastCursor = 14;
			s.cursor = 14;
			return s;
		};
		const draw = (s: ReturnType<typeof lived>, o: Record<string, unknown> = {}) =>
			drawComms(new CommsState(s, ann.id), { topic: room, picked: false, base: '/fleets/harbor-vale', now: NOW, canAsk: false, askHint: '', status: ['off', 'Connecting…'], ...o }).value;

		it('draws joins, leaves and a hidden post as Fleetyard’s server does', () => {
			const s = lived();
			const server = commsPage({ snapshot: s, topic: room, picked: false, base: '/fleets/harbor-vale', me: ann.id, now: NOW, start: '/fleets/harbor-vale/start' }).value;
			const element = draw(s, { startHref: '/fleets/harbor-vale/start' });
			expect(view(element)).toBe(view(server));
			expect(element).toContain('<b>Bea Cho</b> left the fleet');
			expect(element).toContain('<b>Bea Cho</b> was removed from the fleet');
			expect(element).toContain('<b>Bea</b> was removed from the fleet</span>');
			expect(element).toContain('data-cursor="10" data-hidden>');
			expect(element).toContain('A message was hidden by a fleet owner or admin');
		});

		it('offers Hide on posts to owners and admins only, where the transport can, and never on a hidden one', () => {
			const hide = (cursor: number) => `<input type="hidden" name="cursor" value="${cursor}">`;
			expect(draw(lived('owner'))).toContain(hide(11));
			expect(draw(lived('admin'))).toContain(hide(11));
			expect(draw(lived('owner'))).not.toContain(hide(10));
			expect(draw(lived('member'))).not.toContain('data-hide-post');
			expect(draw(lived('owner'), { canHide: false })).not.toContain('data-hide-post');
			// Not on what a first mate said: only posts.
			expect(draw(lived('owner'))).toContain('action="/fleets/harbor-vale/comms/hide" data-hide-post>');
		});

		it('drops a post’s text when its post.hidden lands, and its topic’s preview with it', () => {
			const s = new CommsState(snapshot(), ann.id);
			s.apply({ cursor: 10, topic: room, kind: 'post', at: NOW, actor: bea, body: { text: 'oops, a secret' } });
			expect(drawComms(s, { topic: room, picked: false, base: '', now: NOW, canAsk: false, askHint: '', status: ['live', 'Live'] }).value).toContain('oops, a secret');
			expect(s.apply({ cursor: 11, topic: room, kind: 'post.hidden', at: NOW, actor: ann, body: { cursor: 10 } })).toBe(true);
			expect(s.events.find((e: { cursor: number }) => e.cursor === 10)).toMatchObject({ hidden: true, body: {} });
			const out = drawComms(s, { topic: room, picked: false, base: '', now: NOW, canAsk: false, askHint: '', status: ['live', 'Live'] }).value;
			expect(out).not.toContain('oops, a secret');
			expect(out).toContain('A message was hidden by a fleet owner or admin');
			// The crew room's preview falls back to the post before it.
			expect(out).toContain('Bea: Morning');
		});
	});

	it('moves on by each event once: topics opened and closed, PRs, unread dots, and its own posts read', () => {
		const s = new CommsState(snapshot(), ann.id);
		expect(s.apply({ cursor: 9, topic: pr, kind: 'review.asked', at: NOW, actor: ann, body: {} })).toBe(false);
		const nq = '10000000-0000-4000-8000-000000000004';
		expect(s.apply({ cursor: 12, topic: nq, kind: 'topic.opened', at: NOW, actor: bea, body: { kind: 'question', title: 'Where do certs live?' } })).toBe(true);
		expect(s.topics[0].kind).toBe('crew_room');
		expect(s.topics[1]).toMatchObject({ id: nq, kind: 'question', title: 'Where do certs live?', state: 'open', unread: true, createdBy: bea.id });
		expect(s.apply({ cursor: 13, topic: pr, kind: 'topic.state', at: NOW, actor: bea, body: { state: 'merged' } })).toBe(true);
		expect(s.topic(pr)).toMatchObject({ state: 'merged', lastCursor: 13 });
		expect(s.apply({ cursor: 14, topic: room, kind: 'post', at: NOW, actor: ann, body: { text: 'Mine' } })).toBe(true);
		expect(s.topic(room)).toMatchObject({ read: 14, unread: false });
		// A first mate's post for the person is not their own reading.
		expect(s.apply({ cursor: 15, topic: nq, kind: 'post', at: NOW, actor: { ...ann, mate: true }, body: { text: 'Checked the docs.' } })).toBe(true);
		expect(s.topic(nq)!.unread).toBe(true);
		s.read(nq, 99);
		expect(s.topic(nq)).toMatchObject({ read: 15, unread: false });
		// An event of a topic it never heard of is left for a fresh snapshot.
		expect(s.apply({ cursor: 16, topic: '10000000-0000-4000-8000-0000000000ff', kind: 'post', at: NOW, actor: bea, body: { text: '?' } })).toBe(false);
		expect(s.cursor).toBe(15);
	});
});
