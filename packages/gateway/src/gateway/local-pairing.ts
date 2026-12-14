import type { IncomingMessage, ServerResponse } from 'node:http';
import { readJson } from '../api.js';
import { controlOrigin, type Config } from '../config.js';
import { Passkeys, pinnable } from '../control/webauthn.js';
import type { Pairing, Store, User } from '../store.js';
import { passkeyFingerprint } from '../protocol.js';
import type { AuthorizationPolicy, Principal } from './spi.js';
import { LocalAuthProvider, localSessionId } from './local-auth.js';
import { OidcError } from '../oidc.js';
import { OidcAuthProvider, OidcSignInRefused } from './oidc-auth.js';

/** Paired machines one local owner may have: the cap every gateway had before plans (Fleetyard's now come from its entitlements). */
const MAX_DEVICES = 10;

const UUID = /^[0-9a-f-]{36}$/;

function escapeHtml(value: unknown): string {
	return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}

function sendHtml(res: ServerResponse, status: number, body: string, headers: Record<string, string> = {}) {
	res.writeHead(status, {
		'content-type': 'text/html; charset=utf-8',
		'cache-control': 'no-store',
		'x-content-type-options': 'nosniff',
		'referrer-policy': 'no-referrer',
		'content-security-policy': "default-src 'none'; form-action 'self'; connect-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
		...headers
	});
	res.end(body);
}

function redirect(res: ServerResponse, location: string, headers: Record<string, string> = {}) {
	res.writeHead(303, { location, 'cache-control': 'no-store', ...headers });
	res.end();
}

async function readForm(req: IncomingMessage): Promise<Record<string, string>> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req) {
		size += (chunk as Buffer).length;
		if (size > 64 * 1024) throw new Error('form too large');
		chunks.push(chunk as Buffer);
	}
	return Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString('utf8')));
}

function page(title: string, content: string, script = ''): string {
	return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)} · Wheelhouse Gateway</title><style>
		:root{font:16px/1.5 system-ui,sans-serif;color:#18222d;background:#f3f5f7}body{max-width:46rem;margin:3rem auto;padding:0 1rem}main{background:white;border:1px solid #d8dee5;border-radius:12px;padding:1.5rem;box-shadow:0 4px 18px #17233010}h1{font-size:1.6rem;margin:.1rem 0 1rem}p{margin:.75rem 0}label{display:block;margin:.8rem 0}input{font:inherit;box-sizing:border-box;max-width:100%;padding:.55rem;border:1px solid #8795a3;border-radius:6px}input[type=text],input[type=password]{width:100%}button{font:inherit;padding:.55rem .9rem;border:0;border-radius:6px;background:#175c9b;color:white;cursor:pointer}button:disabled{opacity:.55;cursor:wait}.danger{background:#a32d2d}.muted{color:#596875}.facts{display:grid;grid-template-columns:9rem 1fr;gap:.4rem}.facts dt{font-weight:600}.facts dd{margin:0;overflow-wrap:anywhere}.choices{border:1px solid #d8dee5;border-radius:7px;padding:.7rem}.choices label{font-family:ui-monospace,monospace}.error{color:#a32d2d}.warning{background:#fff4d3;border-left:4px solid #d29c20;padding:.7rem 1rem}.actions{display:flex;gap:.75rem;margin-top:1.2rem}.inline{display:inline}code{overflow-wrap:anywhere}
		</style><body><main><h1>${escapeHtml(title)}</h1>${content}</main>${script}</body></html>`;
}

const BROWSER_SCRIPT = `<script>
(() => {
 const decode = s => { const p='='.repeat((4-s.length%4)%4); const b=atob((s+p).replace(/-/g,'+').replace(/_/g,'/')); return Uint8Array.from(b,c=>c.charCodeAt(0)).buffer; };
 const encode = b => { const a=new Uint8Array(b); let s=''; for(const c of a)s+=String.fromCharCode(c); return btoa(s).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,''); };
 const post = async (url, body) => { const r=await fetch(url,{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify(body)}); const j=await r.json().catch(()=>({})); if(!r.ok)throw new Error(j.message||j.error||'Request failed'); return j; };
 const create = async o => { const p={...o,challenge:decode(o.challenge),user:{...o.user,id:decode(o.user.id)},excludeCredentials:(o.excludeCredentials||[]).map(c=>({...c,id:decode(c.id)}))}; const c=await navigator.credentials.create({publicKey:p}); return {id:c.id,rawId:encode(c.rawId),type:c.type,authenticatorAttachment:c.authenticatorAttachment||undefined,clientExtensionResults:c.getClientExtensionResults(),response:{clientDataJSON:encode(c.response.clientDataJSON),attestationObject:encode(c.response.attestationObject),transports:c.response.getTransports?c.response.getTransports():[]}}; };
 const get = async o => { const p={...o,challenge:decode(o.challenge),allowCredentials:(o.allowCredentials||[]).map(c=>({...c,id:decode(c.id)}))}; const c=await navigator.credentials.get({publicKey:p}); return {id:c.id,rawId:encode(c.rawId),type:c.type,authenticatorAttachment:c.authenticatorAttachment||undefined,clientExtensionResults:c.getClientExtensionResults(),response:{clientDataJSON:encode(c.response.clientDataJSON),authenticatorData:encode(c.response.authenticatorData),signature:encode(c.response.signature),userHandle:c.response.userHandle?encode(c.response.userHandle):undefined}}; };
 for(const form of document.querySelectorAll('[data-local-register]')) form.addEventListener('submit',async e=>{e.preventDefault();const b=form.querySelector('button');b.disabled=true;try{const {ceremonyId,options}=await post('/auth/local/passkey/options',{});const response=await create(options);await post('/auth/local/passkey/verify',{ceremonyId,response,name:form.querySelector('[name=name]').value});location.reload();}catch(err){const x=form.querySelector('[data-error]');x.hidden=false;x.textContent=err.message;b.disabled=false;}});
 for(const form of document.querySelectorAll('[data-local-sign]')) form.addEventListener('submit',async e=>{if(form.dataset.signed==='1')return;e.preventDefault();if(!form.reportValidity())return;const b=form.querySelector('button');b.disabled=true;try{const {ceremonyId,options}=await post(form.action.replace(/\\/(approve|deny)$/,'/options'),{purpose:form.dataset.purpose});const response=await get(options);form.querySelector('[name=pin]').value=JSON.stringify({ceremonyId,response});form.dataset.signed='1';form.submit();}catch(err){const x=form.parentElement.querySelector('[data-error]');if(x){x.hidden=false;x.textContent=err.message;}else alert(err.message);b.disabled=false;}});
})();
</script>`;

export interface LocalPairingOptions {
	/** The local owner's password sign-in, or single sign-on with an OpenID Connect provider. */
	provider: LocalAuthProvider | OidcAuthProvider;
	authorizationPolicy: AuthorizationPolicy;
}

/** Sign-in and pairing approval pages for the headless Gateway's provider: the local owner's, or single sign-on. */
export class LocalPairingApproval {
	private readonly passkeys: Passkeys;
	private ready = false;
	/** Where signing in starts: the local password page, or the redirect to the OpenID Connect provider. */
	private readonly signInPath: string;

	constructor(private readonly config: Config, private readonly store: Store, private readonly options: LocalPairingOptions) {
		this.passkeys = new Passkeys(config, store);
		this.signInPath = options.provider instanceof OidcAuthProvider ? '/auth/oidc' : '/auth/local';
	}

	async initialize(): Promise<void> {
		if (this.options.provider instanceof LocalAuthProvider) await this.options.provider.ensureOwner(this.store);
		this.ready = true;
	}

	async handleRequest(req: IncomingMessage, res: ServerResponse, ip: string, path: string): Promise<boolean> {
		if (!this.ready) throw new Error('Gateway sign-in has not been initialized');
		const provider = this.options.provider;
		if (provider instanceof OidcAuthProvider) {
			if (path === '/auth/oidc' && req.method === 'GET') return this.oidcStart(req, res, ip, provider);
			if (path === '/auth/oidc/callback' && req.method === 'GET') return this.oidcCallback(req, res, ip, provider);
		} else {
			if (path === '/auth/local' && req.method === 'GET') return this.loginPage(req, res, ip, provider);
			if (path === '/auth/local/complete' && req.method === 'POST') return this.completeLogin(req, res, ip, provider);
		}
		if (path === `${this.signInPath}/logout` && req.method === 'POST') return this.logout(req, res, ip);
		if (path === '/auth/local/passkey/options' && req.method === 'POST') return this.passkeyOptions(req, res, ip);
		if (path === '/auth/local/passkey/verify' && req.method === 'POST') return this.passkeyVerify(req, res, ip);
		if (path === '/pair' && req.method === 'GET') return this.pairPage(req, res, ip);
		if (path === '/pair' && req.method === 'POST') return this.pairLookup(req, res, ip);
		const match = /^\/pair\/([0-9a-f-]{36})(?:\/(options|approve|deny))?$/.exec(path);
		if (!match || !UUID.test(match[1]!)) return false;
		if (match[2] === 'options' && req.method === 'POST') return this.pairOptions(req, res, ip, match[1]!);
		if (match[2] === 'approve' && req.method === 'POST') return this.approve(req, res, ip, match[1]!);
		if (match[2] === 'deny' && req.method === 'POST') return this.deny(req, res, ip, match[1]!);
		if (!match[2] && req.method === 'GET') return this.approvalPage(req, res, ip, match[1]!);
		return false;
	}

	private request(req: IncomingMessage, ip: string, body?: string): Request {
		const headers = new Headers();
		if (req.headers.cookie) headers.set('cookie', req.headers.cookie);
		headers.set('x-gateway-client-ip', ip);
		return new Request(`${controlOrigin(this.config)}${req.url ?? '/'}`, {
			method: body === undefined ? 'GET' : 'POST',
			headers,
			...(body === undefined ? {} : { body })
		});
	}

	private async principal(req: IncomingMessage, ip: string): Promise<Principal | undefined> {
		const principal = await this.options.provider.authenticate(this.request(req, ip));
		if (!principal) return undefined;
		const user = await this.store.getUser(principal.subject);
		return user && !user.disabled_at ? principal : undefined;
	}

	private secureCookie(): boolean {
		return this.config.scheme === 'https';
	}

	private originAllowed(req: IncomingMessage): boolean {
		return req.headers.origin === controlOrigin(this.config);
	}

	private async authorized(principal: Principal, action: 'pairing.view' | 'pairing.approve' | 'pairing.deny', id = 'pending'): Promise<boolean> {
		return (await this.options.authorizationPolicy.authorize(principal, action, { type: 'pairing', id })).allowed;
	}

	private async loginPage(req: IncomingMessage, res: ServerResponse, ip: string, provider: LocalAuthProvider, message = ''): Promise<true> {
		if (await this.principal(req, ip)) {
			redirect(res, '/pair');
			return true;
		}
		try {
			const challenge = await provider.begin(this.request(req, ip));
			const csrf = typeof challenge.data?.csrf === 'string' ? challenge.data.csrf : '';
			const content = `<p>Sign in as the configured local Gateway owner.</p>${message ? `<p class="error" role="alert">${escapeHtml(message)}</p>` : ''}<form method="post" action="/auth/local/complete"><input type="hidden" name="challenge" value="${escapeHtml(challenge.id)}"><input type="hidden" name="csrf" value="${escapeHtml(csrf)}"><label>Username<input name="username" autocomplete="username" required maxlength="80"></label><label>Password<input type="password" name="password" autocomplete="current-password" required maxlength="1024"></label><button>Sign in</button></form>`;
			sendHtml(res, 200, page('Local sign in', content));
		} catch {
			sendHtml(res, 429, page('Local sign in', '<p class="error">Too many sign-in attempts. Try again later.</p>'));
		}
		return true;
	}

	private async completeLogin(req: IncomingMessage, res: ServerResponse, ip: string, provider: LocalAuthProvider): Promise<true> {
		if (!this.originAllowed(req)) {
			sendHtml(res, 403, page('Sign in failed', '<p class="error">Sign-in request origin was not accepted.</p>'));
			return true;
		}
		try {
			const form = await readForm(req);
			const challenge = { id: form.challenge ?? '', kind: 'local-password', data: { csrf: form.csrf ?? '' } };
			const body = JSON.stringify({ username: form.username ?? '', password: form.password ?? '', csrf: form.csrf ?? '' });
			const principal = await provider.complete(this.request(req, ip, body), challenge);
			redirect(res, '/pair', { 'set-cookie': provider.cookie(principal, this.secureCookie()) });
		} catch {
			return this.loginPage(req, res, ip, provider, 'Sign-in failed. Check the username and password.');
		}
		return true;
	}

	/** Sends the browser to the OpenID Connect provider, bound to it by a cookie until it comes back. */
	private async oidcStart(req: IncomingMessage, res: ServerResponse, ip: string, provider: OidcAuthProvider): Promise<true> {
		if (await this.principal(req, ip)) {
			redirect(res, '/pair');
			return true;
		}
		try {
			const challenge = await provider.begin(this.request(req, ip));
			redirect(res, String(challenge.data?.url), { 'set-cookie': provider.challengeCookie(challenge.id, this.secureCookie()) });
		} catch (err) {
			const message = err instanceof OidcError ? err.message : `${provider.name} could not be reached`;
			sendHtml(res, 502, page('Sign in', `<p class="error">${escapeHtml(message)}.</p><p><a href="/auth/oidc">Try again</a></p>`));
		}
		return true;
	}

	/** The provider's redirect back: a session for an account this Gateway lets in, or why not. */
	private async oidcCallback(req: IncomingMessage, res: ServerResponse, ip: string, provider: OidcAuthProvider): Promise<true> {
		const request = this.request(req, ip);
		const clear = provider.clearChallengeCookie(this.secureCookie());
		try {
			const principal = await provider.complete(request, provider.challengeOf(request));
			const user = await this.store.getUser(principal.subject);
			if (!user || user.disabled_at) throw new OidcSignInRefused('This account has been disabled');
			res.setHeader('set-cookie', [provider.cookie(principal, this.secureCookie()), clear]);
			redirect(res, '/pair');
		} catch (err) {
			const refused = err instanceof OidcSignInRefused;
			if (!refused && !(err instanceof OidcError)) console.error('single sign-on failed:', (err as Error).message);
			const message = refused || err instanceof OidcError ? (err as Error).message : 'Sign-in failed';
			sendHtml(res, refused ? 403 : 400, page(refused ? 'Not allowed' : 'Sign-in failed', `<p class="error">${escapeHtml(message)}.</p><p><a href="/auth/oidc">Sign in again</a></p>`), { 'set-cookie': clear });
		}
		return true;
	}

	private async logout(req: IncomingMessage, res: ServerResponse, ip: string): Promise<true> {
		if (!this.originAllowed(req)) {
			sendHtml(res, 403, page('Sign out failed', '<p class="error">Request origin was not accepted.</p>'));
			return true;
		}
		const principal = await this.principal(req, ip);
		if (principal) await this.options.provider.revoke(principal);
		const cleared = this.options.provider.clearCookie(this.secureCookie());
		// Straight back to single sign-on would sign the browser in again from the provider's own session.
		if (this.options.provider instanceof OidcAuthProvider) sendHtml(res, 200, page('Signed out', '<p>You are signed out of this Gateway.</p><p><a href="/auth/oidc">Sign in again</a></p>'), { 'set-cookie': cleared });
		else redirect(res, '/auth/local', { 'set-cookie': cleared });
		return true;
	}

	private async loggedIn(req: IncomingMessage, res: ServerResponse, ip: string): Promise<Principal | undefined> {
		const principal = await this.principal(req, ip);
		if (!principal) redirect(res, this.signInPath);
		return principal;
	}

	private async pairPage(req: IncomingMessage, res: ServerResponse, ip: string): Promise<true> {
		const principal = await this.loggedIn(req, res, ip);
		if (!principal) return true;
		if (!(await this.authorized(principal, 'pairing.view'))) {
			sendHtml(res, 403, page('Not allowed', '<p>You are not authorized to manage Gateway pairings.</p>'));
			return true;
		}
		const passkeys = await this.store.listPasskeys(principal.subject);
		const pins = passkeys.map(pinnable).filter((p) => !!p);
		const enroll = pins.length === 0
			? `<section><h2>Set up a passkey</h2><p>A passkey is required to approve pairings. It signs the pairing challenge that the Wheelhouse verifies itself.</p><form data-local-register><label>Passkey name<input name="name" value="This device" maxlength="60" required></label><button>Add passkey</button><p class="error" data-error hidden></p></form></section>`
			: `<p class="muted">${pins.length} passkey${pins.length === 1 ? '' : 's'} available. Pairing approval is confirmed with a passkey.</p><form method="post" action="/pair"><label>Code shown by Wheelhouse<input type="text" name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="12" placeholder="XXXX-XXXX" required></label><button>Continue</button></form>`;
			const content = `<p>Enter the code shown on the machine running Wheelhouse. Never approve a code someone sent you.</p>${enroll}<form class="inline" method="post" action="${this.signInPath}/logout"><button class="danger">Sign out</button></form>`;
		sendHtml(res, 200, page('Pair a machine', content, BROWSER_SCRIPT));
		return true;
	}

	private async pairLookup(req: IncomingMessage, res: ServerResponse, ip: string): Promise<true> {
		const principal = await this.loggedIn(req, res, ip);
		if (!principal) return true;
		if (!this.originAllowed(req)) return this.error(res, 403, 'Request origin was not accepted.');
		try {
			const form = await readForm(req);
			const code = (form.code ?? '').toUpperCase().replace(/[^A-Z2-9]/g, '');
			const pairing = code.length === 8 ? await this.store.findPendingPairingByCode(code) : undefined;
			if (!pairing) return this.pairPageError(res, 'No pending pairing has that code. Codes expire after 10 minutes.');
			redirect(res, `/pair/${pairing.id}`);
		} catch {
			return this.error(res, 400, 'Invalid pairing code.');
		}
		return true;
	}

	private async approvalPage(req: IncomingMessage, res: ServerResponse, ip: string, id: string): Promise<true> {
		const principal = await this.loggedIn(req, res, ip);
		if (!principal) return true;
		if (!(await this.authorized(principal, 'pairing.view', id))) return this.error(res, 403, 'Not authorized to view this pairing.');
		const pairing = await this.pendingPairing(id);
		if (!pairing) return this.error(res, 410, 'This pairing has expired or was already decided.');
		const passkeys = await this.store.listPasskeys(principal.subject);
		const pins = passkeys.map(pinnable).filter((p) => !!p);
		if (pairing.pin_challenge && pins.length === 0) {
			redirect(res, '/pair');
			return true;
		}
		const choices = (pairing.choices || pairing.fingerprint).split(',').map((fp) => `<label><input type="radio" name="fingerprint" value="${escapeHtml(fp)}" required> ${escapeHtml(fp)}</label>`).join('');
		const v2 = !!pairing.pin_challenge;
		const description = v2
			? `This machine will check the approval signature itself and trust only the passkeys shown below.`
			: 'Approving lets this machine connect to your Gateway account. Confirm the approval with your passkey.';
		const pinList = v2 ? `<p>${description}</p><ul>${pins.map((pin) => `<li>${escapeHtml(pin.name)} <code>${escapeHtml(passkeyFingerprint(pin.publicKey))}</code></li>`).join('')}</ul>` : `<p>${description}</p>`;
		const content = `<p class="warning">Only approve a machine you are setting up yourself and can see now. If someone sent you this code, deny it.</p><dl class="facts"><dt>Name</dt><dd>${escapeHtml(pairing.name)}</dd><dt>Platform</dt><dd>${escapeHtml(pairing.platform || '—')}</dd><dt>Started</dt><dd>${new Date(pairing.created_at).toISOString()}</dd><dt>From IP</dt><dd><code>${escapeHtml(pairing.ip || 'unknown')}</code></dd><dt>Key fingerprint</dt><dd><code>${escapeHtml(pairing.fingerprint)}</code></dd></dl>${pinList}<form method="post" action="/pair/${pairing.id}/approve" data-local-sign data-purpose="approve"><label>Machine name<input type="text" name="name" value="${escapeHtml(pairing.name)}" maxlength="60" required></label><fieldset class="choices"><legend>Which fingerprint does the machine show?</legend>${choices}</fieldset><input type="hidden" name="pin"><button>Approve with passkey</button><p class="error" data-error hidden></p></form><form method="post" action="/pair/${pairing.id}/deny" data-local-sign data-purpose="deny"><input type="hidden" name="pin"><button class="danger">Deny with passkey</button><p class="error" data-error hidden></p></form>`;
		sendHtml(res, 200, page('Approve this machine?', content, BROWSER_SCRIPT));
		return true;
	}

	private async pairOptions(req: IncomingMessage, res: ServerResponse, ip: string, id: string): Promise<true> {
		const principal = await this.loggedIn(req, res, ip);
		if (!principal) return true;
		if (!this.originAllowed(req)) return this.jsonError(res, 403, 'Request origin was not accepted.');
		const body = await this.jsonBody(req);
		const purpose = body.purpose;
		if (purpose !== 'approve' && purpose !== 'deny') return this.jsonError(res, 400, 'Invalid pairing action.');
		if (!(await this.authorized(principal, purpose === 'approve' ? 'pairing.approve' : 'pairing.deny', id))) return this.jsonError(res, 403, 'Not authorized to decide this pairing.');
		const pairing = await this.pendingPairing(id);
		if (!pairing) return this.jsonError(res, 410, 'This pairing has expired or was already decided.');
		const passkeys = await this.store.listPasskeys(principal.subject);
		const allow = passkeys.filter((p) => !!pinnable(p));
		if (!allow.length) return this.jsonError(res, 409, 'Add a passkey before deciding on pairings.');
		const sessionId = localSessionId(principal);
		if (!sessionId) return this.jsonError(res, 401, 'Sign in again.');
		const bind = `local-pair:${sessionId}:${id}:${purpose}`;
		const challenge = purpose === 'approve' && pairing.pin_challenge ? pairing.pin_challenge : undefined;
		const ceremony = await this.passkeys.authenticationOptions(bind, allow, challenge);
		this.json(res, 200, ceremony);
		return true;
	}

	private async approve(req: IncomingMessage, res: ServerResponse, ip: string, id: string): Promise<true> {
		const principal = await this.loggedIn(req, res, ip);
		if (!principal) return true;
		if (!this.originAllowed(req)) return this.error(res, 403, 'Request origin was not accepted.');
		if (!(await this.authorized(principal, 'pairing.approve', id))) return this.error(res, 403, 'Not authorized to approve pairings.');
		const pairing = await this.pendingPairing(id);
		if (!pairing) return this.error(res, 410, 'This pairing has expired or was already decided.');
		const form: Record<string, string> = await readForm(req).catch((): Record<string, string> => ({}));
		const signed = this.parseSigned(form.pin);
		const sessionId = localSessionId(principal);
		if (!signed || !sessionId) return this.error(res, 401, 'Confirm this decision with your passkey.');
		const bind = `local-pair:${sessionId}:${id}:approve`;
		const signer = await this.passkeys.verifyAuthentication(signed.ceremonyId, signed.response, bind);
		if (!signer || signer.id !== principal.subject) return this.error(res, 401, 'Confirm this decision with your passkey.');
		const pins = (await this.store.listPasskeys(principal.subject)).map(pinnable).filter((p) => !!p);
		if (pairing.pin_challenge && !pins.length) return this.error(res, 409, 'Add a pinnable passkey before approving this machine.');
		const detail = { pairing: pairing.id, startIp: pairing.ip, approverIp: ip };
		if (form.fingerprint !== pairing.fingerprint) {
			if (await this.store.denyPairing(pairing.id, principal.subject)) await this.store.audit('pairing.denied', { userId: principal.subject, ip, detail: { ...detail, reason: 'wrong_fingerprint' } });
			return this.error(res, 400, 'The selected fingerprint was wrong. This pairing has been denied.');
		}
		if ((await this.store.countDevices(principal.subject)) >= MAX_DEVICES) return this.error(res, 429, `This owner has reached the ${MAX_DEVICES}-machine limit.`);
		const name = String(form.name ?? '').trim().slice(0, 60) || pairing.name;
		const pinResult = pairing.pin_challenge ? JSON.stringify({ passkeys: pins, assertion: signed.response }) : null;
		const device = await this.store.approvePairing(id, principal.subject, name, pinResult);
		if (!device) return this.error(res, 410, 'This pairing has expired or was already decided.');
		await this.store.audit('pairing.approved', { userId: principal.subject, deviceId: device.id, ip, detail: { ...detail, fingerprint: device.fingerprint, ...(pairing.pin_challenge ? { pinned: pins.length } : {}) } });
		const content = `<p><strong>${escapeHtml(device.name)} is paired.</strong> The connector will pick this up within a few seconds and connect.</p>${pairing.pin_challenge ? `<p>The machine will trust only the passkeys approved here.</p>` : ''}<p><a href="/pair">Pair another machine</a></p>`;
		sendHtml(res, 200, page('Machine paired', content));
		return true;
	}

	private async deny(req: IncomingMessage, res: ServerResponse, ip: string, id: string): Promise<true> {
		const principal = await this.loggedIn(req, res, ip);
		if (!principal) return true;
		if (!this.originAllowed(req)) return this.error(res, 403, 'Request origin was not accepted.');
		if (!(await this.authorized(principal, 'pairing.deny', id))) return this.error(res, 403, 'Not authorized to deny pairings.');
		const pairing = await this.pendingPairing(id);
		if (!pairing) return this.error(res, 410, 'This pairing has expired or was already decided.');
		const form: Record<string, string> = await readForm(req).catch((): Record<string, string> => ({}));
		const signed = this.parseSigned(form.pin);
		const sessionId = localSessionId(principal);
		if (!signed || !sessionId) return this.error(res, 401, 'Confirm this decision with your passkey.');
		const signer = await this.passkeys.verifyAuthentication(signed.ceremonyId, signed.response, `local-pair:${sessionId}:${id}:deny`);
		if (!signer || signer.id !== principal.subject) return this.error(res, 401, 'Confirm this decision with your passkey.');
		if (await this.store.denyPairing(id, principal.subject)) await this.store.audit('pairing.denied', { userId: principal.subject, ip, detail: { pairing: id, startIp: pairing.ip, approverIp: ip, reason: 'user' } });
		sendHtml(res, 200, page('Pairing denied', '<p>The connector on that machine will stop and discard its key.</p><p><a href="/pair">Back to pairings</a></p>'));
		return true;
	}

	private async passkeyOptions(req: IncomingMessage, res: ServerResponse, ip: string): Promise<true> {
		const principal = await this.loggedIn(req, res, ip);
		if (!principal) return true;
		if (!this.originAllowed(req)) return this.jsonError(res, 403, 'Request origin was not accepted.');
		const sessionId = localSessionId(principal);
		const user = await this.store.getUser(principal.subject);
		if (!sessionId || !user || user.disabled_at) return this.jsonError(res, 401, 'Sign in again.');
		const existing = await this.store.listPasskeys(user.id);
		if (existing.length) return this.jsonError(res, 409, 'A local passkey is already registered; passkey management is not available on this page.');
		const result = await this.passkeys.registrationOptions(user, existing, `local-register:${sessionId}`);
		this.json(res, 200, result);
		return true;
	}

	private async passkeyVerify(req: IncomingMessage, res: ServerResponse, ip: string): Promise<true> {
		const principal = await this.loggedIn(req, res, ip);
		if (!principal) return true;
		if (!this.originAllowed(req)) return this.jsonError(res, 403, 'Request origin was not accepted.');
		const body = await this.jsonBody(req);
		const sessionId = localSessionId(principal);
		if (!sessionId) return this.jsonError(res, 401, 'Sign in again.');
		const cred = await this.passkeys.verifyRegistration(body.ceremonyId, body.response, `local-register:${sessionId}`);
		if (!cred) return this.jsonError(res, 400, 'The passkey could not be verified. Try again.');
		if ((await this.store.listPasskeys(principal.subject)).length) return this.jsonError(res, 409, 'A local passkey is already registered; passkey management is not available on this page.');
		const name = typeof body.name === 'string' ? body.name.trim().slice(0, 60) : '';
		await this.store.addPasskey({ id: cred.id, user_id: principal.subject, public_key: cred.publicKey, counter: cred.counter, transports: cred.transports, name: name || 'Local passkey' });
		this.json(res, 201, { ok: true });
		return true;
	}

	private async pendingPairing(id: string): Promise<Pairing | undefined> {
		const pairing = UUID.test(id) ? await this.store.getPairing(id) : undefined;
		return pairing?.status === 'pending' && pairing.expires_at > Date.now() ? pairing : undefined;
	}

	private parseSigned(value: string | undefined): { ceremonyId: unknown; response: unknown } | undefined {
		try {
			const parsed: unknown = JSON.parse(value ?? '');
			if (!parsed || typeof parsed !== 'object') return undefined;
			return parsed as { ceremonyId: unknown; response: unknown };
		} catch {
			return undefined;
		}
	}

	private async jsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
		try {
			const value: unknown = await readJson(req);
			return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
		} catch {
			return {};
		}
	}

	private json(res: ServerResponse, status: number, body: unknown) {
		res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
		res.end(JSON.stringify(body));
	}

	private jsonError(res: ServerResponse, status: number, message: string): true {
		this.json(res, status, { error: message });
		return true;
	}

	private error(res: ServerResponse, status: number, message: string): true {
		sendHtml(res, status, page(status === 410 ? 'Pairing unavailable' : 'Pairing decision failed', `<p class="error">${escapeHtml(message)}</p><p><a href="/pair">Back to Gateway</a></p>`));
		return true;
	}

	private pairPageError(res: ServerResponse, message: string): true {
		sendHtml(res, 400, page('Pairing code not found', `<p class="error">${escapeHtml(message)}</p><p><a href="/pair">Try again</a></p>`));
		return true;
	}
}
