import { json } from '@sveltejs/kit';
import { needsPasskey } from '$lib/tv';
import { NO_STORE, readJson } from './http';
import { currentInbox, getRuntime } from './runtime';
import { requirePasskey } from './stepup';

/**
 * Take a decision from a glance view, the TV's or the phone's: `{ cardId, action:
 * "approve" | "decline", pick?, note? }` with an Idempotency-Key header. Approve
 * answers the card as the inbox's Approve does (with `pick`, the option chosen on
 * a one-call question); decline asks Firstmate to change course, with the
 * captain's note or `declined`. It goes to Firstmate like any answer, through the
 * inbox (lib/server/inbox), and shares nothing else with /api/inbox.
 *
 * A decision that needs a passkey (the vault, a secret, anything destructive,
 * lib/tv.ts needsPasskey) is never approved on a TV, whoever asks: `403
 * {"error":"needs_phone"}` (`passkey: 'refuse'`). On the phone (`passkey: 'ask'`)
 * approving one needs the captain's passkey wherever there is one to ask for
 * (lib/server/stepup.ts); a decline never does.
 */
export async function decide(
	request: Request,
	opts: { route: string; passkey: 'refuse' | 'ask'; declined: string }
): Promise<Response> {
	const runtime = await getRuntime();
	if (!runtime.configured)
		return json({ message: runtime.error }, { status: 503, headers: NO_STORE });
	const read = await readJson(request, 8 * 1024);
	if (!read.ok) return read.response;
	const { cardId, action, pick, note } = read.body;
	if (typeof cardId !== 'string' || (action !== 'approve' && action !== 'decline')) {
		return json(
			{ message: 'Name the card, and approve or decline it.' },
			{ status: 400, headers: NO_STORE }
		);
	}
	const card = (await currentInbox()).cards.find((c) => c.id === cardId);
	if (!card)
		return json(
			{ message: 'That decision is no longer open.' },
			{ status: 404, headers: NO_STORE }
		);
	const sensitive = needsPasskey(card);
	if (sensitive && opts.passkey === 'refuse') {
		return json(
			{
				error: 'needs_phone',
				message: 'This decision needs your passkey: finish it on your phone.'
			},
			{ status: 403, headers: NO_STORE }
		);
	}
	const words = typeof note === 'string' ? note.replace(/\s+/g, ' ').trim().slice(0, 500) : '';
	const call = card.choices?.calls.length === 1 ? card.choices.calls[0] : null;
	if (
		pick !== undefined &&
		(action !== 'approve' || typeof pick !== 'string' || !call?.options.some((o) => o.id === pick))
	) {
		return json(
			{ message: 'That option is not one of this question’s.' },
			{ status: 400, headers: NO_STORE }
		);
	}
	if (sensitive && action === 'approve') {
		const ask = await requirePasskey(
			request,
			opts.route,
			{ cardId, action, pick: pick ?? null, note: words },
			'Approving this'
		);
		if (ask) return ask;
	}
	const r = await runtime.inbox.answer(request.headers.get('idempotency-key'), {
		cardId,
		...(action === 'approve'
			? {
					choice: 'approve',
					...(pick && call ? { picks: { [call.id]: pick as string } } : {}),
					...(words ? { note: words } : {})
				}
			: { choice: 'fix', note: words || opts.declined })
	});
	if (!r.ok) return json({ message: r.error }, { status: r.status, headers: NO_STORE });
	return json(
		{ replay: !r.created, delivery: r.message.delivery },
		{ status: r.created ? 201 : 200, headers: NO_STORE }
	);
}
