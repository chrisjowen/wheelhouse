// Fleetyard control plane: passkey ceremonies and a few form helpers. No dependencies.
(() => {
	const b64uToBuf = (s) => {
		const pad = '='.repeat((4 - (s.length % 4)) % 4);
		const bin = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
		return Uint8Array.from(bin, (c) => c.charCodeAt(0)).buffer;
	};
	const bufToB64u = (buf) => {
		const bytes = new Uint8Array(buf);
		let bin = '';
		for (const b of bytes) bin += String.fromCharCode(b);
		return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
	};

	async function post(url, body) {
		const res = await fetch(url, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body),
			credentials: 'same-origin'
		});
		const data = await res.json().catch(() => ({}));
		// Errors are sentences; anything that looks like a bare code gets one.
		if (!res.ok) throw new Error(data.error && !/^[a-z_]+$/.test(data.error) ? data.error : 'That did not work. Reload the page and try again.');
		return data;
	}

	// The browser's own passkey prompt. A failure keeps the browser's error name and message and how
	// long the prompt was open, shows them, and reports them to the gateway's log.
	class PromptError extends Error {
		constructor(ceremony, err, ms) {
			super((err && err.message) || String(err));
			this.name = (err && err.name) || 'Error';
			this.ceremony = ceremony;
			this.ms = ms;
		}
	}

	async function prompt(ceremony, call) {
		const started = Date.now();
		try {
			return await call();
		} catch (err) {
			const e = new PromptError(ceremony, err, Date.now() - started);
			post('/auth/prompt-failed', { ceremony, name: e.name, message: e.message, ms: e.ms }).catch(() => {});
			throw e;
		}
	}

	async function create(options) {
		const publicKey = {
			...options,
			challenge: b64uToBuf(options.challenge),
			user: { ...options.user, id: b64uToBuf(options.user.id) },
			excludeCredentials: (options.excludeCredentials || []).map((c) => ({ ...c, id: b64uToBuf(c.id) }))
		};
		const cred = await prompt('create', () => navigator.credentials.create({ publicKey }));
		return {
			id: cred.id,
			rawId: bufToB64u(cred.rawId),
			type: cred.type,
			authenticatorAttachment: cred.authenticatorAttachment || undefined,
			clientExtensionResults: cred.getClientExtensionResults(),
			response: {
				clientDataJSON: bufToB64u(cred.response.clientDataJSON),
				attestationObject: bufToB64u(cred.response.attestationObject),
				transports: cred.response.getTransports ? cred.response.getTransports() : []
			}
		};
	}

	async function get(options) {
		const publicKey = {
			...options,
			challenge: b64uToBuf(options.challenge),
			allowCredentials: (options.allowCredentials || []).map((c) => ({ ...c, id: b64uToBuf(c.id) }))
		};
		const cred = await prompt('get', () => navigator.credentials.get({ publicKey }));
		return {
			id: cred.id,
			rawId: bufToB64u(cred.rawId),
			type: cred.type,
			authenticatorAttachment: cred.authenticatorAttachment || undefined,
			clientExtensionResults: cred.getClientExtensionResults(),
			response: {
				clientDataJSON: bufToB64u(cred.response.clientDataJSON),
				authenticatorData: bufToB64u(cred.response.authenticatorData),
				signature: bufToB64u(cred.response.signature),
				userHandle: cred.response.userHandle ? bufToB64u(cred.response.userHandle) : undefined
			}
		};
	}

	function promptMessage(err) {
		const what =
			err.name === 'NotAllowedError'
				? err.ceremony === 'create'
					? 'No passkey was created: the passkey prompt was closed, timed out, or refused. Try again and finish every step it shows.'
					: 'The passkey prompt was closed, timed out, or refused. Try again.'
				: err.name === 'InvalidStateError' && err.ceremony === 'create'
					? 'This device already has a passkey for this account.'
					: 'The passkey prompt failed.';
		return `${what} (Browser said ${err.name} after ${Math.round(err.ms / 1000)}s: ${err.message})`;
	}

	function showError(scope, err) {
		const el = scope.querySelector('[data-error]') || document.querySelector('[data-error]');
		const msg = err instanceof PromptError ? promptMessage(err) : (err && err.message) || String(err);
		if (el) {
			el.textContent = msg;
			el.hidden = false;
		} else alert(msg);
	}

	function busy(button, on) {
		if (!button) return;
		button.disabled = on;
		button.classList.toggle('busy', on);
	}

	// Link an account from before GitHub sign-in to the GitHub account just signed in with.
	for (const btn of document.querySelectorAll('[data-passkey="signin"]')) {
		btn.addEventListener('click', async () => {
			busy(btn, true);
			try {
				const { ceremonyId, options } = await post('/auth/options', { purpose: 'signin' });
				const response = await get(options);
				const done = await post('/auth/verify', { purpose: 'signin', ceremonyId, response });
				location.href = done.next || btn.dataset.next || '/machines';
			} catch (err) {
				showError(btn.parentElement, err);
				busy(btn, false);
			}
		});
	}

	// Forms that need a fresh passkey confirmation first ("now"): sign the step-up, then send.
	for (const form of document.querySelectorAll('form[data-stepup-form="now"]')) {
		form.addEventListener('submit', async (e) => {
			if (form.dataset.signed === '1') return;
			e.preventDefault();
			if (!form.reportValidity()) return;
			// Ask first: once the passkey has signed, the form is sent.
			if (form.dataset.confirm && !confirm(form.dataset.confirm)) return;
			const btn = form.querySelector('button');
			busy(btn, true);
			try {
				const { ceremonyId, options } = await post('/auth/options', { purpose: 'stepup' });
				const response = await get(options);
				form.querySelector('input[name="stepup"]').value = JSON.stringify({ ceremonyId, response });
				form.dataset.signed = '1';
				form.submit();
			} catch (err) {
				showError(form.parentElement, err);
				busy(btn, false);
			}
		});
	}

	// A machine that checks sessions itself: sign its challenge for this session, then enter it.
	for (const form of document.querySelectorAll('form[data-sign-session]')) {
		form.addEventListener('submit', async (e) => {
			e.preventDefault();
			const btn = form.querySelector('button');
			const view = form.querySelector('input[name="view"]');
			const next = form.querySelector('input[name="next"]');
			const replaces = form.querySelector('input[name="replaces"]');
			busy(btn, true);
			try {
				const { ceremonyId, sessionId, options } = await post(`${form.action}/options`, {});
				const response = await get(options);
				const done = await post(`${form.action}/verify`, {
					ceremonyId,
					sessionId,
					response,
					view: view ? view.value : '',
					next: next ? next.value : undefined,
					replaces: replaces ? replaces.value : undefined
				});
				location.href = done.next;
			} catch (err) {
				showError(form.closest('article, section') || form.parentElement, err);
				busy(btn, false);
			}
		});
	}

	// Give a machine the account's current passkeys, signed with one it already trusts.
	for (const form of document.querySelectorAll('form[data-sign-pins]')) {
		form.addEventListener('submit', async (e) => {
			e.preventDefault();
			const btn = form.querySelector('button');
			busy(btn, true);
			try {
				const { ref, options } = await post(`${form.action}/options`, {});
				const response = await get(options);
				const done = await post(`${form.action}/verify`, { ref, response });
				location.href = done.next || '/machines';
			} catch (err) {
				showError(form.closest('article, section') || form.parentElement, err);
				busy(btn, false);
			}
		});
	}

	// Approve or remove a computer that reaches the hosted machines over SSH: the passkey signs the
	// whole new list of computers, which each machine checks itself.
	for (const form of document.querySelectorAll('form[data-sign-mates]')) {
		form.addEventListener('submit', async (e) => {
			e.preventDefault();
			if (form.dataset.confirm && !confirm(form.dataset.confirm)) return;
			const btn = form.querySelector('button');
			busy(btn, true);
			try {
				const next = form.dataset.next || undefined;
				const { ceremonyId, options } = await post(`${form.action}/options`, { next });
				const response = await get(options);
				const done = await post(`${form.action}/verify`, { ceremonyId, response, next });
				location.href = done.next || '/account';
			} catch (err) {
				showError(form.closest('article, section') || form.parentElement, err);
				busy(btn, false);
			}
		});
	}

	// Approve a pairing by signing the machine's challenge, so it can pin the account's passkeys.
	for (const form of document.querySelectorAll('form[data-sign-pairing]')) {
		form.addEventListener('submit', async (e) => {
			if (form.dataset.signed === '1') return;
			e.preventDefault();
			if (!form.reportValidity()) return;
			// Ask first: once the passkey has signed, the form is sent.
			if (form.dataset.confirm && !confirm(form.dataset.confirm)) return;
			const btn = form.querySelector('button');
			busy(btn, true);
			try {
				const { ceremonyId, options } = await post(form.action.replace(/\/approve$/, '/options'), {});
				const response = await get(options);
				form.querySelector('input[name="pin"]').value = JSON.stringify({ ceremonyId, response });
				form.dataset.signed = '1';
				form.submit();
			} catch (err) {
				showError(form.parentElement, err);
				busy(btn, false);
			}
		});
	}

	// Make an account (an invite, or the allow-list) or use a recovery invite: create the first (or a
	// recovery) passkey. data-invite is where its options and verify live.
	for (const form of document.querySelectorAll('form[data-invite]')) {
		form.addEventListener('submit', async (e) => {
			// Continue without a passkey (where passkeys are optional) is a plain post.
			if (e.submitter && e.submitter.hasAttribute('data-no-passkey')) return;
			e.preventDefault();
			const at = form.dataset.invite;
			const data = Object.fromEntries(new FormData(form));
			const btn = form.querySelector('button');
			busy(btn, true);
			try {
				const { ceremonyId, options } = await post(`${at}/options`, data);
				const response = await create(options);
				const done = await post(`${at}/verify`, { ...data, ceremonyId, response });
				location.href = done.next || '/machines';
			} catch (err) {
				showError(form.parentElement, err);
				busy(btn, false);
			}
		});
	}

	// Add another passkey from the account page.
	for (const form of document.querySelectorAll('form[data-add-passkey]')) {
		form.addEventListener('submit', async (e) => {
			e.preventDefault();
			const data = Object.fromEntries(new FormData(form));
			const btn = form.querySelector('button');
			busy(btn, true);
			try {
				const { ceremonyId, options } = await post('/account/passkeys/options', {});
				const response = await create(options);
				const done = await post('/account/passkeys/verify', { ...data, ceremonyId, response });
				location.href = done.next || '/account';
			} catch (err) {
				showError(form.parentElement, err);
				busy(btn, false);
			}
		});
	}

	// Connect a computer with a one-time pairing key (protocol.md §3.7): the passkey signs a challenge made
	// from the key, the key shows only once signed, and the page then follows it until a computer uses it.
	for (const root of document.querySelectorAll('[data-pair-key]')) {
		const form = root.querySelector('form[data-make-pairing-key]');
		const show = (state) => {
			for (const el of root.querySelectorAll('[data-key-state]')) el.hidden = el.dataset.keyState !== state;
		};
		const forget = () => {
			root.querySelector('[data-key-value]').value = '';
		};
		const follow = (id) => {
			const left = root.querySelector('[data-key-left]');
			const timer = setInterval(async () => {
				const s = await fetch(`/pair/key/${id}`, { credentials: 'same-origin' })
					.then((r) => (r.ok ? r.json() : null))
					.catch(() => null);
				if (!s) return;
				if (s.status === 'waiting') {
					const min = Math.ceil(s.expiresIn / 60);
					left.textContent = `It works once, and runs out in ${min} minute${min === 1 ? '' : 's'}.`;
					return;
				}
				clearInterval(timer);
				forget();
				if (s.status === 'used' && s.computer) {
					root.querySelector('[data-key-computer]').textContent = s.computer.name;
					root.querySelector('[data-key-computer-detail]').textContent = [s.computer.platform, s.computer.ip && `from ${s.computer.ip}`, `device key ${s.computer.fingerprint}`].filter(Boolean).join(' · ');
					root.querySelector('[data-key-disconnect]').action = `/machines/${s.computer.id}/remove`;
					return show('used');
				}
				root.querySelector('[data-key-gone-why]').textContent =
					s.status === 'expired' ? 'That key ran out before a computer used it.' : s.status === 'cancelled' ? 'That key is cancelled.' : 'That key has been used.';
				show('gone');
			}, 3000);
		};
		form.addEventListener('submit', async (e) => {
			e.preventDefault();
			const btn = form.querySelector('button');
			busy(btn, true);
			try {
				// Where passkeys are optional, someone with none gets the key at once, made with their recent sign-in.
				const started = await post('/pair/key/options', {});
				const made = started.key ? started : await post('/pair/key/verify', { ceremonyId: started.ceremonyId, response: await get(started.options) });
				root.querySelector('[data-key-value]').value = made.key;
				root.querySelector('[data-key-cancel]').action = `/pair/key/${made.id}/cancel`;
				show('shown');
				follow(made.id);
			} catch (err) {
				showError(form.parentElement, err);
				busy(btn, false);
			}
		});
	}

	// Approve stays disabled until a fingerprint is picked.
	for (const form of document.querySelectorAll('form[data-fingerprint-pick]')) {
		const approve = form.querySelector('[data-approve]');
		form.addEventListener('change', () => {
			approve.disabled = !form.querySelector('input[name="fingerprint"]:checked');
		});
	}

	for (const form of document.querySelectorAll('form[data-confirm]:not([data-stepup-form="now"]):not([data-sign-mates])')) {
		form.addEventListener('submit', (e) => {
			if (!confirm(form.dataset.confirm)) e.preventDefault();
		});
	}

	for (const input of document.querySelectorAll('[data-select]')) {
		input.addEventListener('focus', () => input.select());
	}

	// Copy buttons copy the field beside them; where the clipboard is refused, the field is left selected.
	for (const button of document.querySelectorAll('[data-copy-button]')) {
		button.addEventListener('click', async () => {
			const input = button.parentElement.querySelector('input');
			input.select();
			try {
				await navigator.clipboard.writeText(input.value);
				button.textContent = 'Copied';
			} catch {
				// selected: copy it by hand
			}
		});
	}

	// Launch a Firstmate: the ways to pay follow the agent picked, and the price follows the size.
	for (const form of document.querySelectorAll('form[data-launch-form]')) {
		const update = () => {
			const agent = (form.querySelector('input[name="agent"]:checked') || {}).value;
			for (const group of form.querySelectorAll('[data-pay-for]')) {
				const on = group.dataset.payFor === agent;
				group.hidden = !on;
				for (const input of group.querySelectorAll('input[name="pay"]')) input.disabled = !on;
				if (on && !group.querySelector('input[name="pay"]:checked')) {
					const first = group.querySelector('input[name="pay"]');
					if (first) first.checked = true;
				}
			}
			const size = form.querySelector('input[name="size"]:checked');
			const out = form.querySelector('[data-summary-price]');
			if (size && out) out.textContent = `$${size.dataset.price}`;
		};
		form.addEventListener('change', update);
		update();
	}

	// Delete stays disabled until the machine's name is typed.
	for (const form of document.querySelectorAll('form[data-typed-confirm]')) {
		const input = form.querySelector('input[name="confirm"]');
		const button = form.querySelector('button');
		const check = () => (button.disabled = input.value.trim() !== form.dataset.typedConfirm);
		input.addEventListener('input', check);
		check();
	}

	// A hosted machine coming up: move its bar and steps along from the expected time.
	const progresses = document.querySelectorAll('[data-progress]');
	if (progresses.length) {
		const tick = () => {
			for (const p of progresses) {
				const since = Number(p.dataset.since);
				const expected = Number(p.dataset.expected) || 60000;
				const steps = [...p.querySelectorAll('li[data-of]')];
				const last = p.querySelector('li[data-step="last"]');
				if (last.classList.contains('now')) {
					for (const li of steps) li.className = 'done';
					continue;
				}
				// Never quite full: the last step finishes when the connector actually dials in.
				const f = Math.min(0.95, (Date.now() - since) / expected);
				p.querySelector('progress').value = Math.round(f * 100);
				const at = Math.min(steps.length - 1, Math.floor(f * steps.length));
				steps.forEach((li, i) => (li.className = i < at ? 'done' : i === at ? 'now' : ''));
			}
		};
		tick();
		setInterval(tick, 500);
	}

	// While a hosted machine is in motion, reload when it gets anywhere: its page then shows Open.
	// The reload is a fresh GET of the address, never a resend of the form a page came from.
	const hosted = document.querySelectorAll('[data-hosted]');
	const refresh = () => location.replace(location.pathname + location.search);
	if (hosted.length) {
		const seen = new Map([...hosted].map((el) => [el.dataset.hosted, `${el.dataset.state}:${el.dataset.reachable}`]));
		const moving = () => [...hosted].some((el) => ['provisioning', 'starting', 'stopping', 'deleting'].includes(el.dataset.state) || (el.dataset.state === 'running' && !el.dataset.reachable));
		const poll = async () => {
			try {
				const res = await fetch('/hosted/status.json', { credentials: 'same-origin' });
				if (res.ok) {
					const { machines } = await res.json();
					if ([...seen.keys()].some((id) => !machines.some((m) => m.id === id))) return refresh();
					for (const m of machines) {
						const was = seen.get(m.id);
						if (was !== undefined && was !== `${m.state}:${m.reachable ? '1' : ''}`) return refresh();
					}
				}
			} catch {
				// try again next tick
			}
			setTimeout(poll, moving() ? 2000 : 30000);
		};
		setTimeout(poll, moving() ? 2000 : 30000);
	}

	// Open woke this machine and it is back: open it. After the deferred scripts, so pwa.js has
	// marked the form for the installed app; the address loses ?open=1 so going back doesn't reopen.
	const autoOpen = document.querySelector('form[data-auto-open]');
	if (autoOpen) {
		document.addEventListener('DOMContentLoaded', () => {
			history.replaceState(null, '', location.pathname);
			autoOpen.requestSubmit();
		});
	}

	// Keep online/offline current on My machines.
	const machines = document.querySelectorAll('[data-device]');
	if (machines.length) {
		setInterval(async () => {
			try {
				const res = await fetch('/machines/status.json', { credentials: 'same-origin' });
				if (!res.ok) return;
				const { devices } = await res.json();
				for (const d of devices) {
					const card = document.querySelector(`[data-device="${d.id}"]`);
					if (!card) continue;
					const dot = card.querySelector('[data-status]');
					dot.classList.toggle('online', d.online);
					dot.textContent = d.online ? 'Online' : d.remotesOff ? 'Remotes off' : 'Offline';
					const open = card.querySelector('form[action$="/open"] button');
					if (open) open.disabled = !d.online;
				}
			} catch {
				// try again next tick
			}
		}, 10000);
	}

	// Keep Admin > Connected now current while it is open.
	const connected = document.querySelector('[data-connected-now]');
	if (connected) {
		setInterval(async () => {
			if (document.hidden) return;
			try {
				const res = await fetch(location.pathname, { credentials: 'same-origin' });
				if (!res.ok) return;
				const fresh = new DOMParser().parseFromString(await res.text(), 'text/html').querySelector('[data-connected-now]');
				if (fresh) connected.replaceChildren(...fresh.childNodes);
			} catch {
				// try again next tick
			}
		}, 15000);
	}

	// Fleetyard v1's Account page: is Wheelhouse running on this computer? A request it can't read
	// (no-cors) still says whether anything answers there. The browser may first ask to let this site
	// reach the local network; refused, or with nothing answering, the page says how to install it.
	const probe = document.querySelector('[data-wheelhouse-probe]');
	if (probe) {
		const show = (found) => {
			for (const el of probe.querySelectorAll('[data-probe]')) el.hidden = (el.dataset.probe === 'found') !== found;
		};
		const look = async () => {
			const stop = new AbortController();
			const timer = setTimeout(() => stop.abort(), 2500);
			try {
				await fetch(`${probe.dataset.wheelhouseProbe}/favicon.svg`, { mode: 'no-cors', cache: 'no-store', signal: stop.signal });
				show(true);
				return true;
			} catch {
				show(false);
				return false;
			} finally {
				clearTimeout(timer);
			}
		};
		look().then((found) => {
			if (found) return;
			// Started meanwhile? Look again now and then while the page is open.
			const again = setInterval(async () => {
				if (!document.hidden && (await look())) clearInterval(again);
			}, 5000);
		});
	}
})();
