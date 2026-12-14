// The machine's own sign-in page (protocol.md §12.5): static, bundled with the connector, and the
// only thing it serves before the user has signed in. Its script and style come from the machine's
// own origin, so the page runs under `script-src 'self'` with nothing inline.

export const SIGNIN_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Sign in to this machine</title>
<link rel="stylesheet" href="/__whm/signin.css">
<script src="/__whm/signin.js" defer></script>
</head>
<body>
<main>
<h1>Sign in to this machine</h1>
<p>This machine serves its own address. Sign in with a passkey it trusts; the gateway carries this connection but can't read it.</p>
<p class="host" id="host"></p>
<button type="button" id="signin">Sign in with a passkey</button>
<p class="status" id="status" role="status"></p>
</main>
</body>
</html>
`;

export const SIGNIN_CSS = `:root { color-scheme: light dark; --fg: #1d232b; --muted: #5b6573; --bg: #f6f7f9; --card: #fff; --accent: #2457d6; --line: #d9dee6; }
@media (prefers-color-scheme: dark) { :root { --fg: #e8ebf0; --muted: #9aa4b2; --bg: #12161c; --card: #1b2129; --accent: #7aa2ff; --line: #2c3440; } }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg); color: var(--fg); font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; padding: 16px; }
main { width: 100%; max-width: 26rem; background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 24px; }
h1 { font-size: 1.25rem; margin: 0 0 8px; }
p { margin: 0 0 16px; color: var(--muted); }
.host { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.8rem; word-break: break-all; color: var(--fg); }
button { width: 100%; padding: 12px 16px; border: 0; border-radius: 8px; background: var(--accent); color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
button:disabled { opacity: 0.6; cursor: default; }
.status { margin: 16px 0 0; min-height: 1.5em; }
`;

export const SIGNIN_JS = `'use strict';
(() => {
	const decode = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
	const encode = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
	const post = (path, body) => fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
	const button = document.getElementById('signin');
	const status = document.getElementById('status');
	document.getElementById('host').textContent = location.host;
	async function signIn() {
		button.disabled = true;
		status.textContent = '';
		try {
			const c = await post('/__whm/challenge', {});
			if (!c.ok) throw new Error(c.status === 429 ? 'Too many sign-ins from here. Try again in a few minutes.' : 'This machine could not start a sign-in.');
			const { challenge, credentials, rpId } = await c.json();
			const credential = await navigator.credentials.get({
				publicKey: { challenge: decode(challenge), rpId, allowCredentials: credentials.map((id) => ({ type: 'public-key', id: decode(id) })), userVerification: 'required', timeout: 300000 }
			});
			const r = credential.response;
			const assertion = {
				id: encode(credential.rawId),
				response: { clientDataJSON: encode(r.clientDataJSON), authenticatorData: encode(r.authenticatorData), signature: encode(r.signature), ...(r.userHandle ? { userHandle: encode(r.userHandle) } : {}) }
			};
			const s = await post('/__whm/signin', { assertion });
			if (!s.ok) throw new Error((await s.json().catch(() => ({}))).error || 'This machine refused the sign-in.');
			location.reload();
		} catch (err) {
			status.textContent = err && err.name === 'NotAllowedError' ? 'The passkey prompt was closed or timed out.' : (err && err.message) || String(err);
			button.disabled = false;
		}
	}
	button.addEventListener('click', signIn);
})();
`;
