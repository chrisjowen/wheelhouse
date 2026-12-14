// First-run onboarding: where a new account starts (the cloud or your own computer), launching a
// hosted Firstmate (size, agent, who pays), and the guide to installing Wheelhouse on your own
// computer and pairing it. The agent's sign-in happens on the machine itself, in its Wheelhouse's
// setup wizard, which starts with the answers given here (src/hosted/agents.ts).
import crypto from 'node:crypto';
import { BRAND } from '../brand.js';
import { AGENTS, payOptions, type Agent } from '../hosted/agents.js';
import { dollars, SIZES, type Size } from '../hosted/catalog.js';
import { html, icon, raw, type Html } from './html.js';

/**
 * Why a hosted machine can't be picked: coming soon (`soon`, on a managed gateway, or one whose fleet
 * the operator hasn't switched them on for), or not on this gateway at all.
 */
export interface CloudOff {
	soon: boolean;
	text: string;
}

/** Why the cloud can't be picked, or undefined when it can. */
export function cloudOff(o: { hostedOn: boolean; canLaunch: boolean; managed: boolean }): CloudOff | undefined {
	if (o.canLaunch) return undefined;
	if (!o.hostedOn && !o.managed) return { soon: false, text: 'Hosted machines are not available on this gateway yet.' };
	return { soon: true, text: 'Use your own computer meanwhile.' };
}

/** Marks something not open yet, wherever the app shows it. */
export const SOON = html`<span class="pill tone-off" data-soon>Coming soon</span>`;

/** A choice that can't be picked, in place of its link: what it will be, and why not yet. */
export function offChoice(off: CloudOff, attrs: { choice?: string }, title: string, what: string): Html {
	return html`<div class="surface off" ${attrs.choice ? raw(`data-choice="${attrs.choice}"`) : ''}><span class="ic">${icon('cloud', 22)}</span><h2>${title} ${off.soon ? SOON : ''}</h2>
		<p class="muted">${what}</p><p class="muted small">${off.text}</p></div>`;
}

/** A new account's first page: two ways to get a Firstmate, your own computer first while the cloud is coming soon. */
export function startPage(opts: { name: string; off?: CloudOff; brandName: string }): Html {
	const from = dollars(SIZES.small.monthly.auto);
	const cloud = opts.off
		? offChoice(opts.off, { choice: 'cloud' }, 'Launch in the cloud', `A private machine we run with Firstmate and ${BRAND.app} on it, working while your laptop sleeps.`)
		: html`<a class="surface" href="/launch" data-choice="cloud"><span class="ic">${icon('cloud', 22)}</span><h2>Launch in the cloud</h2>
			<p class="muted">We run a private machine with Firstmate and ${BRAND.app} on it. Pick a size and an agent, sign the agent in on the machine, and start working.</p>
			<ul><li>Nothing to install</li><li>Keeps working while your laptop sleeps</li><li>Stops itself when idle</li></ul>
			<span class="go">Launch a Firstmate · from ${from} a month →</span></a>`;
	const local = html`<a class="surface" href="/local" data-choice="local"><span class="ic">${icon('machines', 22)}</span><h2>Use my own computer</h2>
		<p class="muted">Install ${BRAND.app} on your Mac or Linux machine, set it up there, then connect it here to reach it from anywhere.</p>
		<ul><li>Free: it is your hardware</li><li>It connects out to ${opts.brandName}, so there are no ports to open</li><li>Every session is checked against your passkeys</li></ul>
		<span class="go">Show me how →</span></a>`;
	return html`<h1>Welcome aboard, <em>${opts.name}</em></h1>
		<p class="lede">${opts.off
			? html`A Firstmate runs your coding crew, and ${BRAND.app} is where you talk to it. Connect the computer yours runs on, and reach its ${BRAND.app} from any browser or your phone.`
			: html`A Firstmate runs your coding crew from a machine of its own, and ${BRAND.app} is where you talk to it. Pick where yours runs. You can add more of either later.`}</p>
		<div class="bigchoice" data-start>${opts.off ? html`${local}${cloud}` : html`${cloud}${local}`}</div>`;
}

/** Launch a hosted Firstmate: size, agent, who pays. */
export function launchPage(opts: { name: string; brandName: string; region: string; stepup: string; requestId?: string; error?: string; values?: Record<string, string> }): Html {
	const v = opts.values ?? {};
	const size = (v.size as Size) in SIZES ? (v.size as Size) : 'small';
	const agent = (v.agent as Agent) in AGENTS ? (v.agent as Agent) : 'claude';
	const pay = v.pay ?? payOptions(agent).find((o) => o.ready)!.value;
	const step = (n: number, title: string) => html`<legend><span class="step-no">${n}</span>${title}</legend>`;
	return html`<p class="crumbs"><a href="/start">Get started</a> / Launch in the cloud</p>
		<h1>Launch a <em>Firstmate</em></h1>
		<p class="lede">A private machine of your own with Firstmate and ${BRAND.app} on it. Once it is up, open it and sign the agent in there: your login or key goes to the machine, never to ${opts.brandName}.</p>
		${opts.error ? html`<p class="error" role="alert">${opts.error}</p>` : ''}
		<form method="post" action="/hosted" class="form-grid" data-launch-form data-stepup-form="${opts.stepup}">
			<input type="hidden" name="stepup" value="">
			<input type="hidden" name="requestId" value="${opts.requestId ?? crypto.randomUUID()}">
			<input type="hidden" name="region" value="${opts.region}">
			<input type="hidden" name="plan" value="auto">
			<input type="hidden" name="crew" value="first">
			<div class="surface pad">
				<fieldset class="choices-field">${step(1, 'Size')}<div class="choices">
					${(Object.entries(SIZES) as [Size, (typeof SIZES)[Size]][]).map(
						([k, s]) => html`<label class="choice"><input type="radio" name="size" value="${k}" ${k === size ? 'checked' : ''} data-price="${s.monthly.auto}">
							<span class="t">${s.label}<span class="price">${dollars(s.monthly.auto)}/mo</span></span>
							<span class="s">${s.vcpu} vCPU · ${s.memoryGb} GB · ${s.diskGb} GB disk</span><span class="s">${s.fits}</span></label>`
					)}
				</div></fieldset>
				<fieldset class="choices-field">${step(2, 'Agent')}<div class="choices">
					${(Object.entries(AGENTS) as [Agent, (typeof AGENTS)[Agent]][]).map(
						([k, a]) => html`<label class="choice"><input type="radio" name="agent" value="${k}" ${k === agent ? 'checked' : ''}>
							<span class="t">${a.label}</span><span class="s">${a.detail}</span></label>`
					)}
				</div></fieldset>
				<fieldset class="choices-field">${step(3, 'Paid with')}
					${(Object.keys(AGENTS) as Agent[]).map(
						(k) => html`<div class="choices pay-group" data-pay-for="${k}" ${k === agent ? '' : raw('hidden')}>
							${payOptions(k).map((o) =>
								o.ready
									? html`<label class="choice"><input type="radio" name="pay" value="${o.value}" ${k === agent && o.value === pay ? 'checked' : ''} ${k === agent ? '' : 'disabled'}>
										<span class="t">${o.label}</span><span class="s">${o.detail}</span></label>`
									: html`<div class="choice soon" aria-disabled="true"><span class="t">${o.label} ${SOON}</span><span class="s">${o.detail}</span></div>`
							)}
						</div>`
					)}
				</fieldset>
				<details class="more-options"><summary>Name</summary>
					<label>Machine name <input name="name" required maxlength="40" value="${v.name ?? opts.name}" autocomplete="off" spellcheck="false" pattern="[A-Za-z0-9][A-Za-z0-9 ._\\-]*"></label>
				</details>
			</div>
			<aside class="surface pad summary">
				<p class="mono-label">Monthly</p>
				<p class="big"><span data-summary-price>${dollars(SIZES[size].monthly.auto)}</span><small> / month</small></p>
				<p class="small muted">Stops after 4 hours idle and wakes when you open it. Display only while hosted machines are in preview: nothing is charged.</p>
				<button class="primary wide">Launch with passkey</button>
				<p class="small muted">About a minute to come up. Then open it: its setup asks only for the agent's sign-in.</p>
			</aside>
		</form>`;
}

/** The guide to running Wheelhouse on your own computer, then pairing it here. */
export function localPage(gateway: string, brandName: string): Html {
	const cmd = (text: string) => html`<pre class="cmd"><code>${text}</code></pre>`;
	return html`<p class="crumbs"><a href="/start">Get started</a> / Your own computer</p>
		<h1>Use your <em>own computer</em></h1>
		<p class="lede">${BRAND.app}, Firstmate and your agent run on your computer. ${brandName} only carries the connection, which your computer opens to it, so nothing listens on the internet.</p>
		<ol class="guide">
			<li class="surface pad"><h2>Install ${BRAND.app}</h2>
				<p class="muted">It needs Node.js 22 or newer, git and tmux.</p>
				${cmd('npm i -g @chrisjowen/wheelhouse')}</li>
			<li class="surface pad"><h2>Run it and set it up</h2>
				${cmd('wheelhouse open')}
				<p class="muted">It opens in your browser and, the first time, walks you through its setup: where Firstmate lives, the agent it runs in (Claude Code, Codex or Pi) and the agent's sign-in.</p></li>
			<li class="surface pad"><h2>Connect it here</h2>
				<p>In ${BRAND.app}, open <strong>Remotes</strong>, set the gateway to <code>${gateway}</code> and press <strong>Start</strong>. It shows a code and a fingerprint. Or, in a terminal:</p>
				${cmd(`wheelhouse remote connect --gateway ${gateway}`)}</li>
			<li class="surface pad"><h2>Pair</h2>
				<p>Type the code it shows, pick its fingerprint and approve with your passkey. It then shows up under Machines.</p>
				<div class="actions"><a class="button primary" href="/pair">Pair with a code</a></div></li>
		</ol>`;
}
