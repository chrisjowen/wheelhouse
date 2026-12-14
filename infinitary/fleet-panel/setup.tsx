import type { PanelIntegrations } from '@infinitary/contracts';
import { Button, Input } from '@infinitary/ui';
import { useEffect, useState } from 'react';
import { BRIDGE, call, type Fleets, type Status } from './bridge';

/**
 * The first run: four steps from nothing to a connected Feed. Each step is done when the
 * bridge says so, so a step finished elsewhere (in a terminal) folds here too.
 *
 * 1. Install the Fleet bridge: run it, and add it as Infinitary's "Fleet bridge" connection.
 * 2. Connect to your fleet: Fleetyard, your team's gateway, or a one-time pairing key.
 * 3. Pick your fleet.
 * 4. Choose what goes each way, then Finish.
 */

export type Reach = 'missing' | 'waiting' | 'stopped' | 'running';

const STEPS = [
	'Install the Fleet bridge',
	'Connect to your fleet',
	'Pick your fleet',
	'Choose what goes each way'
];

const hostOf = (url: string) => {
	try {
		return new URL(url).host;
	} catch {
		return url;
	}
};

export function Setup(props: {
	integrations: PanelIntegrations;
	status: Status | null;
	reach: Reach;
	waitingWords: string | null;
	refresh: () => Promise<void>;
	toast: (text: string) => void;
	onFinish: (s: { share: boolean; inbound: boolean }) => Promise<void>;
}) {
	const s = props.status;
	const step = props.reach !== 'running' || !s ? 0 : !s.paired ? 1 : !s.fleet ? 2 : 3;
	const done = [
		'Running · in your connections as “Fleet bridge”',
		s?.paired ? `Paired with ${hostOf(s.paired.gateway)} as ${s.paired.ship}` : '',
		s?.fleet?.name ?? '',
		''
	];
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
							{i === 0 ? <Install {...props} /> : null}
							{i === 1 ? <Pair {...props} /> : null}
							{i === 2 ? <PickFleet {...props} /> : null}
							{i === 3 ? <EachWay {...props} /> : null}
						</div>
					) : null}
				</div>
			))}
		</div>
	);
}

function Install(props: Parameters<typeof Setup>[0]) {
	const [checking, setChecking] = useState(false);
	const check = async () => {
		setChecking(true);
		await props.refresh();
		setChecking(false);
	};
	return (
		<>
			<p>
				A small program that runs on this computer beside Infinitary. It is the <b>ship</b> your
				fleet sees, and the connection this panel reads through. In Infinitary it only reads your
				tasks, and puts fleet notes in your Inbox.
			</p>
			{props.reach === 'stopped' ? (
				<p className="fp-warnline">
					The Fleet bridge connection is here, but the bridge is not running. Start it from your own
					terminal:
				</p>
			) : (
				<p>In your own terminal (Infinitary never starts it for you):</p>
			)}
			<div className="fp-cmd">
				{props.reach === 'stopped'
					? 'wheelhouse fleet-bridge start'
					: 'npm install -g @chrisjowen/wheelhouse && wheelhouse fleet-bridge start'}
			</div>
			{props.reach === 'missing' ? (
				<p>
					Then in Infinitary, <b>Settings → Integrations → Add an MCP server</b>: name it{' '}
					<span className="mono">Fleet bridge</span>, and for what it runs paste the line{' '}
					<span className="mono">wheelhouse fleet-bridge status</span> prints after{' '}
					<span className="mono">mcp</span>.
				</p>
			) : null}
			{props.reach === 'waiting' ? (
				<p className="fp-warnline">
					Infinitary asks you once to allow the bridge's reads: answer its card with Always allow.
					{props.waitingWords ? ` (${props.waitingWords})` : ''}
				</p>
			) : null}
			<div className="fp-acts" style={{ marginTop: 0 }}>
				<Button
					size="sm"
					variant="primary"
					pending={checking}
					pendingLabel="Checking"
					onClick={() => void check()}
				>
					I ran it · check again
				</Button>
			</div>
		</>
	);
}

type How = 'fleetyard' | 'own' | 'key';

function Pair(props: Parameters<typeof Setup>[0]) {
	const [how, setHow] = useState<How>('fleetyard');
	const [addr, setAddr] = useState('');
	const [key, setKey] = useState('');
	const [busy, setBusy] = useState(false);
	const pairing = props.status?.pairing ?? null;
	const connect = async () => {
		setBusy(true);
		const input =
			how === 'key'
				? { key: key.trim(), gateway: addr.trim() || undefined }
				: { gateway: how === 'own' ? addr.trim() : 'fleetyard' };
		const got = await call<Status>(props.integrations, BRIDGE, 'bridge_connect', input);
		setBusy(false);
		if (!got.ok)
			props.toast(
				got.waiting
					? "Allow the bridge to connect in Infinitary's card, then press Connect again."
					: got.message
			);
		else if (got.value.paired) props.toast("Paired. This computer is in your fleet's ships.");
		await props.refresh();
	};
	const back = async () => {
		await call(props.integrations, BRIDGE, 'bridge_connect', { cancel: true });
		await props.refresh();
	};
	if (pairing)
		return (
			<>
				<p>
					Open <b>{hostOf(pairing.verificationUri)}/pair</b>, signed in, type this code and pick
					this fingerprint. Then approve.
				</p>
				<div className="fp-code">
					<span className="fp-hint">Code</span>
					<span className="big">{pairing.code}</span>
					<span className="fp-hint">Fingerprint</span>
					<span className="mono">{pairing.fingerprint}</span>
				</div>
				<div className="fp-acts" style={{ marginTop: 0 }}>
					<a className="fp-chip" href={pairing.verificationUri} target="_blank" rel="noreferrer">
						Open {hostOf(pairing.verificationUri)}/pair
					</a>
					<span className="fp-hint">Waiting for your approval</span>
					<Button size="sm" variant="ghost" onClick={() => void back()}>
						Back
					</Button>
				</div>
			</>
		);
	return (
		<>
			<p>Where does your fleet live?</p>
			<div className="fp-opts" role="radiogroup" aria-label="Where your fleet lives">
				<label className="fp-opt">
					<input
						type="radio"
						name="fp-how"
						checked={how === 'fleetyard'}
						onChange={() => setHow('fleetyard')}
					/>
					<span>
						<b>Fleetyard</b>
						<span className="sub">fleetyard.io · you sign in there with your account</span>
					</span>
				</label>
				<label className="fp-opt">
					<input
						type="radio"
						name="fp-how"
						checked={how === 'own'}
						onChange={() => setHow('own')}
					/>
					<span>
						<b>Your team's own gateway</b>
						<span className="sub">the address your fleet owner gave you</span>
					</span>
				</label>
				<label className="fp-opt">
					<input
						type="radio"
						name="fp-how"
						checked={how === 'key'}
						onChange={() => setHow('key')}
					/>
					<span>
						<b>I have a pairing key</b>
						<span className="sub">
							a one-time <span className="mono">whpk_…</span> key someone made for you; no browser
							needed
						</span>
					</span>
				</label>
			</div>
			{how === 'own' || how === 'key' ? (
				<Input
					mono
					placeholder={how === 'own' ? 'gateway.example.com' : 'Its gateway (empty for Fleetyard)'}
					value={addr}
					onChange={(e) => setAddr(e.target.value)}
					onSend={() => void connect()}
				/>
			) : null}
			{how === 'key' ? (
				<Input
					mono
					placeholder="whpk_…"
					value={key}
					onChange={(e) => setKey(e.target.value)}
					onSend={() => void connect()}
				/>
			) : null}
			{props.status?.pairingError ? (
				<p className="fp-warnline">{props.status.pairingError}</p>
			) : null}
			<div className="fp-acts" style={{ marginTop: 0 }}>
				<Button
					size="sm"
					variant="primary"
					pending={busy}
					pendingLabel="Connecting"
					onClick={() => void connect()}
				>
					Connect
				</Button>
			</div>
		</>
	);
}

function PickFleet(props: Parameters<typeof Setup>[0]) {
	const [fleets, setFleets] = useState<Fleets | null>(null);
	const [why, setWhy] = useState<string | null>(null);
	const [pick, setPick] = useState<string | null>(null);
	const [invite, setInvite] = useState('');
	const [joining, setJoining] = useState(false);
	const [busy, setBusy] = useState(false);
	useEffect(() => {
		void call<Fleets>(props.integrations, BRIDGE, 'bridge_fleets').then((got) => {
			if (!got.ok)
				return setWhy(
					got.waiting ? "Allow the bridge to list your fleets in Infinitary's card." : got.message
				);
			setFleets(got.value);
			setPick(
				got.value.fleets.find((f) => f.kind !== 'personal')?.slug ??
					got.value.fleets[0]?.slug ??
					null
			);
		});
	}, [props.integrations]);
	const use = async (input: { fleet?: string; invite?: string }) => {
		setBusy(true);
		const got = await call<Status>(props.integrations, BRIDGE, 'bridge_setup', input);
		setBusy(false);
		if (!got.ok)
			props.toast(got.waiting ? "Allow it in Infinitary's card, then try again." : got.message);
		await props.refresh();
	};
	const chosen = fleets?.fleets.find((f) => f.slug === pick);
	return (
		<>
			{why ? <p className="fp-warnline">{why}</p> : null}
			{fleets && fleets.fleets.length === 0 ? (
				<p>You are in no fleet yet. Join one with an invite link.</p>
			) : null}
			{fleets && fleets.fleets.length ? (
				<p>You are in these fleets. The bridge joins the one you pick.</p>
			) : null}
			<div className="fp-opts" role="radiogroup" aria-label="Your fleets">
				{(fleets?.fleets ?? []).map((f) => (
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
								{f.thisShip || f.kind === 'personal' ? '' : ' · the bridge joins it'}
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
			{joining ? (
				<Input
					mono
					placeholder="An invite link, ending /join/…"
					value={invite}
					onChange={(e) => setInvite(e.target.value)}
					onSend={() => void use({ invite: invite.trim() })}
				/>
			) : null}
			<div className="fp-acts" style={{ marginTop: 0 }}>
				{joining ? (
					<Button
						size="sm"
						variant="primary"
						pending={busy}
						onClick={() => void use({ invite: invite.trim() })}
					>
						Join
					</Button>
				) : (
					<Button
						size="sm"
						variant="primary"
						pending={busy}
						off={!pick}
						onClick={() => pick && void use({ fleet: pick })}
					>
						Use this fleet
					</Button>
				)}
				<Button size="sm" variant="ghost" onClick={() => setJoining(!joining)}>
					{joining ? 'Pick from my fleets' : 'Join with an invite link'}
				</Button>
			</div>
		</>
	);
}

function EachWay(props: Parameters<typeof Setup>[0]) {
	const s = props.status!;
	const [share, setShare] = useState(s.settings.share);
	const [inbound, setInbound] = useState(s.settings.inbound);
	const [busy, setBusy] = useState(false);
	const inf = s.infinitary;
	return (
		<>
			<div className="fp-opts">
				<label className="fp-opt">
					<input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} />
					<span>
						<b>Share what my first mate does</b>
						<span className="sub">
							tasks started, pull requests raised and merged, checks failing, as ship events in{' '}
							{s.fleet?.slug}. Never your chats or code.
						</span>
					</span>
				</label>
				<label className="fp-opt">
					<input type="checkbox" checked={inbound} onChange={(e) => setInbound(e.target.checked)} />
					<span>
						<b>Bring fleet notifications to Infinitary</b>
						<span className="sub">
							review asks, alerts, questions: as cards here, and one click hands one to your first
							mate as an Inbox note
						</span>
					</span>
				</label>
			</div>
			{inf.ok ? (
				<p className="fp-okline">Infinitary command is on (Settings → Integrations)</p>
			) : inf.trouble === 'off' ? (
				<p className="fp-warnline">
					Handing things to your first mate and sharing its work need the Infinitary command, which
					is off by default. Turn it on in <b>Settings → Integrations → Infinitary command</b>.
				</p>
			) : inf.message ? (
				<p className="fp-warnline">{inf.message}</p>
			) : null}
			<div className="fp-acts" style={{ marginTop: 0 }}>
				<Button
					size="sm"
					variant="primary"
					pending={busy}
					pendingLabel="Connecting"
					onClick={async () => {
						setBusy(true);
						await props.onFinish({ share, inbound });
						setBusy(false);
					}}
				>
					Finish · connect
				</Button>
				{!inf.ok ? (
					<Button size="sm" variant="ghost" onClick={() => void props.refresh()}>
						Check again
					</Button>
				) : null}
			</div>
		</>
	);
}
