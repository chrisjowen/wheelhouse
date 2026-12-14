// The agent a new hosted machine's Firstmate runs in and who pays for it: asked when it is launched,
// then handed to the machine as Wheelhouse's setup answers (setup-answers.json, schema
// wheelhouse-setup-answers.v1), so its setup wizard starts with them and asks only for the sign-in.
// The ways to pay follow Wheelhouse's own wizard (its src/lib/agent.ts) on a machine the cloud made.
// No key or token is ever asked for here: an API key is typed into the machine's own wizard, which
// keeps it in the machine's vault.

export type Agent = 'claude' | 'codex' | 'pi';
export type Auth = 'subscription' | 'apikey' | 'ours';
/** Whose account: a subscription's (claude, chatgpt) or an API key's (anthropic, openai). */
export type Provider = 'claude' | 'chatgpt' | 'anthropic' | 'openai';

export interface SetupAnswers {
	agent: Agent;
	auth: Auth;
	/** null only when we pay (`ours`). */
	provider: Provider | null;
}

export const ANSWERS_SCHEMA = 'wheelhouse-setup-answers.v1';

export const AGENTS: Record<Agent, { label: string; detail: string }> = {
	claude: { label: 'Claude Code', detail: "Anthropic's coding agent. Firstmate's own home." },
	codex: { label: 'Codex', detail: "OpenAI's coding agent." },
	pi: { label: 'Pi', detail: 'A small open-source agent that works with several providers.' }
};

export interface PayOption extends SetupAnswers {
	/** The form's value: `<auth>:<provider>`, or `ours`. */
	value: string;
	label: string;
	detail: string;
	/** false: shown as coming soon, never picked. */
	ready: boolean;
}

const option = (agent: Agent, auth: Auth, provider: Provider | null, label: string, detail: string, ready = true): PayOption => ({
	agent,
	auth,
	provider,
	value: provider ? `${auth}:${provider}` : auth,
	label,
	detail,
	ready
});

/** The ways to pay for `agent`, in the order the launch page shows them. */
export function payOptions(agent: Agent): PayOption[] {
	const list =
		agent === 'claude'
			? [
					option(agent, 'subscription', 'claude', 'My Claude subscription', 'Sign in with your Claude Pro or Max account on the machine.'),
					// Coming soon: the machine's own Wheelhouse setup wizard marks Claude Code with an Anthropic API key as not ready
					// (Wheelhouse src/lib/agent.ts), so offering it here would launch a machine that cannot finish its setup.
					// Enabling it needs Wheelhouse first.
					option(agent, 'apikey', 'anthropic', 'My Anthropic API key', 'Claude Code billed to an Anthropic API key.', false)
				]
			: agent === 'codex'
				? [
						option(agent, 'subscription', 'chatgpt', 'My ChatGPT subscription', 'Sign in with your ChatGPT Plus or Pro account on the machine.'),
						option(agent, 'apikey', 'openai', 'My OpenAI API key', 'Typed into the machine itself, which keeps it in its own vault.')
					]
				: [
						option(agent, 'subscription', 'chatgpt', 'My ChatGPT subscription', 'Sign in with your ChatGPT Plus or Pro account on the machine.'),
						option(agent, 'subscription', 'claude', 'My Claude subscription', 'Pi with a Claude Pro or Max account.', false),
						option(agent, 'apikey', 'openai', 'My OpenAI API key', 'Typed into the machine itself, which keeps it in its own vault.'),
						option(agent, 'apikey', 'anthropic', 'My Anthropic API key', 'Typed into the machine itself, which keeps it in its own vault.')
					];
	return [...list, option(agent, 'ours', null, 'Yours', 'We pay for the model; nothing to sign in to.', false)];
}

/**
 * What a machine is set up for when nobody chose (an admin's create, an older form): every hosted
 * machine gets setup answers, since without them its Wheelhouse runs the normal local setup (Claude
 * Code, and Firstmate started before anyone signed in) instead of the cloud one.
 */
export const DEFAULT_ANSWERS: SetupAnswers = { agent: 'claude', auth: 'subscription', provider: 'claude' };

/** Every way to set a machine up that is ready, as `<agent> <pay>` for a single select. */
export function readyChoices(): { value: string; label: string }[] {
	return (Object.keys(AGENTS) as Agent[]).flatMap((a) =>
		payOptions(a)
			.filter((o) => o.ready)
			.map((o) => ({ value: `${a} ${o.value}`, label: answersWords(o) }))
	);
}

export const isAgent = (v: unknown): v is Agent => typeof v === 'string' && Object.hasOwn(AGENTS, v);

/** The answers an agent and a way to pay make, or what is wrong with them. */
export function parseAnswers(agent: unknown, pay: unknown): SetupAnswers | string {
	if (!isAgent(agent)) return 'Pick the agent your Firstmate runs in.';
	const o = payOptions(agent).find((p) => p.value === pay);
	if (!o) return 'Pick how the agent is paid for.';
	if (!o.ready) return `${o.label} for ${AGENTS[agent].label} is coming soon. Pick another way to pay.`;
	return { agent: o.agent, auth: o.auth, provider: o.provider };
}

/** Answers read back from a machine's record, or null when it has none (or they are not ones we offer). */
export function storedAnswers(m: { agent: string | null; auth: string | null; provider: string | null }): SetupAnswers | null {
	if (!m.agent || !m.auth) return null;
	const a = parseAnswers(m.agent, m.provider ? `${m.auth}:${m.provider}` : m.auth);
	return typeof a === 'string' ? null : a;
}

/** setup-answers.json as the machine's Wheelhouse reads it; `fleetyardUrl` is where it links back to Fleetyard. */
export function answersJson(a: SetupAnswers, fleetyardUrl: string): string {
	return JSON.stringify({ schema: ANSWERS_SCHEMA, agent: a.agent, auth: a.auth, provider: a.provider, fleetyardUrl });
}

/** "Claude Code, with my Claude subscription". */
export function answersWords(a: SetupAnswers): string {
	const o = payOptions(a.agent).find((p) => p.auth === a.auth && p.provider === a.provider);
	const how = o ? o.label.charAt(0).toLowerCase() + o.label.slice(1) : a.auth;
	return `${AGENTS[a.agent].label}, ${a.auth === 'ours' ? 'paid by us' : `with ${how}`}`;
}
