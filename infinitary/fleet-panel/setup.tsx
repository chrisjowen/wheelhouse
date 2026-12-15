import type { PanelIntegrations, PanelPoint } from '@infinitary/contracts';
import { Button, Input } from '@infinitary/ui';
import { useEffect, useState } from 'react';
import { DRAFT_MAX, FLEETYARD, listFleets, reportWords, type FleetChoice } from './fleet';

/**
 * The first run: three steps from nothing to a connected Feed. A step is done when Fleetyard
 * says so, so a step finished elsewhere (in Settings) folds here too.
 *
 * 1. Add Fleetyard and sign in: the fleet MCP server, added as Infinitary's "Fleetyard"
 *    connection, which signs in with the person's Fleetyard account in their browser.
 * 2. Pick your fleet.
 * 3. Your first mate and the fleet: wake it on fleet notifications, have it report its own work,
 *    and, optionally, the Fleet bridge for sharing every task without a report. Then Finish.
 */

/** How the Fleetyard connection answers: not added, signed out, waiting on a card, or there. */
export type Reach = 'missing' | 'signin' | 'waiting' | 'down' | 'ok';

const STEPS = ['Add Fleetyard and sign in', 'Pick your fleet', 'Your first mate and the fleet'];

/** The fleet MCP server's address on a gateway, as the person names the gateway. */
export function mcpAddress(raw: string): string | null {
	const s = raw.trim();
	if (!s || /^fleetyard(\.io)?$/i.test(s)) return 'https://fleetyard.io/v1/mcp';
	let u: URL;
	try {
		u = new URL(/^[a-z]+:\/\//i.test(s) ? s : `https://${s}`);
	} catch {
		return null;
	}
	const local =
		u.hostname === 'localhost' || u.hostname.endsWith('.localhost') || u.hostname === '127.0.0.1';
	if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return null;
	return `${u.origin}/v1/mcp`;
}

export function Setup(props: {
	integrations: PanelIntegrations;
	point: PanelPoint;
	reach: Reach;
	words: string | null;
	fleet: string | null;
	refresh: () => Promise<void>;
	toast: (text: string) => void;
	onPick: (fleet: FleetChoice) => Promise<void>;
	onFinish: () => Promise<void>;
}) {
	const step = props.reach !== 'ok' ? 0 : !props.fleet ? 1 : 2;
	const done = ['In your connections as “Fleetyard”, signed in', props.fleet ?? '', ''];
	return (
		<div>
			<p className="fp-intro">
				<b>Connect Infinitary to your fleet.</b> See what your fleet is doing, review their pull
				requests, and hand things to your first mate in one click.
			</p>
			<div className="fp-track" aria-hidden="true">
				{STEPS.map((t, i) => (
					<i key={t} className={i <= step ? 'on' : ''} />
				))}
			</div>
			{STEPS.map((title, i) => (
				<div
					key={title}
					className={`fp-step${i < step ? 'done' : i === step ? 'now' : ''}`}
					data-step={i}
				>
					<div className="fp-step-h">
						<span className="fp-num">{i < step ? '✓' : i + 1}</span>
						{title}
						{i < step ? <span className="fp-doneline">{done[i]}</span> : null}
					</div>
					{i === step ? (
						<div className="fp-step-b">
							{i === 0 ? <AddServer {...props} /> : null}
							{i === 1 ? <PickFleet {...props} /> : null}
							{i === 2 ? <FirstMate {...props} /> : null}
						</div>
					) : null}
				</div>
			))}
		</div>
	);
}

type Where = 'fleetyard' | 'own';

/** Puts `text` on the clipboard, saying so; a frame without the clipboard says to select it. */
async function copy(text: string, toast: (t: string) => void) {
	try {
		await navigator.clipboard.writeText(text);
		toast('Copied');
	} catch {
		toast('Select the address and copy it');
	}
}

function AddServer(props: Parameters<typeof Setup>[0]) {
	const [where, setWhere] = useState<Where>('fleetyard');
	const [addr, setAddr] = useState('');
	const [checking, setChecking] = useState(false);
	const url = mcpAddress(where === 'fleetyard' ? '' : addr);
	const check = async () => {
		setChecking(true);
		await props.refresh();
		setChecking(false);
	};
	const open = async () => {
		if (!(await props.point.openSettings('integrations')))
			props.toast('Open Settings → Integrations in Infinitary');
	};
	if (props.reach === 'signin')
		return (
			<>
				<p className="fp-warnline">
					Fleetyard is in your connections but signed out. Sign in again from its row in{' '}
					<b>Settings → Integrations</b>.
				</p>
				<div className="fp-acts" style={{ marginTop: 0 }}>
					<Button size="sm" variant="primary" onClick={() => void open()}>
						Open Integrations
					</Button>
					<Button size="sm" variant="ghost" pending={checking} onClick={() => void check()}>
						I signed in · check again
					</Button>
				</div>
			</>
		);
	return (
		<>
			<p>
				Your fleet has an MCP server. Add it in Infinitary once and sign in with your Fleetyard
				account: this panel, and your first mate, reach the fleet through it.
			</p>
			<div className="fp-opts" role="radiogroup" aria-label="Where your fleet lives">
				<label className="fp-opt">
					<input
						type="radio"
						name="fp-where"
						checked={where === 'fleetyard'}
						onChange={() => setWhere('fleetyard')}
					/>
					<span>
						<b>Fleetyard</b>
						<span className="sub">fleetyard.io</span>
					</span>
				</label>
				<label className="fp-opt">
					<input
						type="radio"
						name="fp-where"
						checked={where === 'own'}
						onChange={() => setWhere('own')}
					/>
					<span>
						<b>Your team's own gateway</b>
						<span className="sub">the address your fleet owner gave you</span>
					</span>
				</label>
			</div>
			{where === 'own' ? (
				<Input
					mono
					placeholder="gateway.example.com"
					value={addr}
					onChange={(e) => setAddr(e.target.value)}
				/>
			) : null}
			<ol className="fp-howto">
				<li>
					In <b>Settings → Integrations</b>, add an MCP server.
				</li>
				<li>
					Name it <span className="mono">{FLEETYARD}</span>, and give it this address:
					{url ? (
						<span className="fp-cmd fp-copyable">
							<span>{url}</span>
							<button type="button" onClick={() => void copy(url, props.toast)}>
								Copy
							</button>
						</span>
					) : (
						<span className="fp-warnline"> a gateway is an https address.</span>
					)}
				</li>
				<li>
					<b>Connect</b> opens Fleetyard in your browser: sign in, and allow Infinitary.
				</li>
			</ol>
			{props.reach === 'waiting' ? (
				<p className="fp-warnline">
					Infinitary asks you once to allow this panel's reads: answer its card with Always allow.
				</p>
			) : props.reach === 'down' && props.words ? (
				<p className="fp-warnline">{props.words}</p>
			) : null}
			<div className="fp-acts" style={{ marginTop: 0 }}>
				<Button size="sm" variant="primary" onClick={() => void open()}>
					Open Integrations
				</Button>
				<Button
					size="sm"
					variant="ghost"
					pending={checking}
					pendingLabel="Checking"
					onClick={() => void check()}
				>
					I added it · check again
				</Button>
			</div>
		</>
	);
}

function PickFleet(props: Parameters<typeof Setup>[0]) {
	const [fleets, setFleets] = useState<FleetChoice[] | null>(null);
	const [why, setWhy] = useState<string | null>(null);
	const [pick, setPick] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	useEffect(() => {
		void listFleets(props.integrations).then((got) => {
			if (!got.ok)
				return setWhy(
					got.waiting ? "Allow Fleetyard to list your fleets in Infinitary's card." : got.message
				);
			setFleets(got.value);
			setPick(got.value.find((f) => f.kind !== 'personal')?.slug ?? got.value[0]?.slug ?? null);
		});
	}, [props.integrations]);
	const chosen = fleets?.find((f) => f.slug === pick);
	return (
		<>
			{why ? <p className="fp-warnline">{why}</p> : null}
			{fleets && fleets.length === 0 ? (
				<p>
					You are in no fleet yet, or you allowed Infinitary none. Join one on Fleetyard with an
					invite link, then check again.
				</p>
			) : null}
			{fleets && fleets.length ? <p>The fleets you allowed Infinitary to reach:</p> : null}
			<div className="fp-opts" role="radiogroup" aria-label="Your fleets">
				{(fleets ?? []).map((f) => (
					<label key={f.slug} className="fp-opt">
						<input
							type="radio"
							name="fp-fleet"
							checked={pick === f.slug}
							onChange={() => setPick(f.slug)}
						/>
						<span>
							<b>{f.kind === 'personal' ? 'Just me' : f.name}</b>
							<span className="sub">
								<span className="mono">{f.slug}</span> ·{' '}
								{f.kind === 'personal' ? 'your personal fleet' : `team · ${f.role}`}
							</span>
						</span>
					</label>
				))}
			</div>
			{chosen?.kind === 'personal' ? (
				<p className="fp-warnline">
					A personal fleet has nobody else in it: no feed, no reviews. Pick a team fleet to talk to
					people.
				</p>
			) : null}
			<div className="fp-acts" style={{ marginTop: 0 }}>
				<Button
					size="sm"
					variant="primary"
					pending={busy}
					off={!chosen}
					onClick={async () => {
						if (!chosen) return;
						setBusy(true);
						await props.onPick(chosen);
						setBusy(false);
					}}
				>
					Use this fleet
				</Button>
				{fleets && fleets.length === 0 ? (
					<Button size="sm" variant="ghost" onClick={() => void props.refresh()}>
						Check again
					</Button>
				) : null}
			</div>
		</>
	);
}

function FirstMate(props: Parameters<typeof Setup>[0]) {
	const [busy, setBusy] = useState(false);
	const fleet = props.fleet ?? '';
	const tell = async () => {
		const words = reportWords(fleet).slice(0, DRAFT_MAX);
		if (await props.point.draft(words))
			props.toast('It is in your message to your first mate: send it when you are ready.');
		else void copy(words, props.toast);
	};
	const automation = async () => {
		if (!(await props.point.openSettings('automation')))
			props.toast('Open Settings → Automation in Infinitary');
	};
	return (
		<>
			<div className="fp-opts">
				<div className="fp-opt info">
					<span>
						<b>Wake my first mate on fleet notifications</b>
						<span className="sub">
							In <b>Settings → Automation</b>, add a rule on Fleetyard's{' '}
							<span className="mono">A resource changed</span>. Then review asks, alerts and
							questions, and whatever you send it from here, reach your first mate at once.
						</span>
						<span className="fp-acts">
							<Button size="sm" variant="ghost" onClick={() => void automation()}>
								Open Automation
							</Button>
						</span>
					</span>
				</div>
				<div className="fp-opt info">
					<span>
						<b>Share what my first mate does</b>
						<span className="sub">
							Your first mate reports its tasks and pull requests to {fleet} through Fleetyard:
							titles and links only, never your chats or code. Ask it once.
						</span>
						<span className="fp-acts">
							<Button size="sm" variant="ghost" onClick={() => void tell()}>
								Ask my first mate
							</Button>
						</span>
					</span>
				</div>
				<div className="fp-opt info">
					<span>
						<b>Or share every task without asking</b>
						<span className="sub">
							Optional: the Fleet bridge reads Infinitary's task history on this computer and shares
							each step as it happens, so your first mate need not report it. In your own terminal,
							with Wheelhouse installed:
						</span>
						<span className="fp-cmd">
							wheelhouse fleet-bridge start && wheelhouse fleet-bridge pair && wheelhouse
							fleet-bridge use {fleet}
						</span>
					</span>
				</div>
			</div>
			<div className="fp-acts" style={{ marginTop: 0 }}>
				<Button
					size="sm"
					variant="primary"
					pending={busy}
					pendingLabel="Connecting"
					onClick={async () => {
						setBusy(true);
						await props.onFinish();
						setBusy(false);
					}}
				>
					Finish · connect
				</Button>
			</div>
		</>
	);
}
