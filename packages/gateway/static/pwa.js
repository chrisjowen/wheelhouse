// Fleetyard as an installed app: registers the service worker, keeps an opened machine inside
// the app, and on My machines offers a phone that isn't running the app yet a way to add it to the
// home screen.

/**
 * Which "Add to home screen" hint to show: 'ios' (Share, then Add to Home Screen), 'prompt' (an
 * Install button for the browser's own prompt, Android only) or '' for none.
 */
function installHint({ standalone, dismissed, ios, android, canPrompt }) {
	if (standalone || dismissed) return '';
	if (ios) return 'ios';
	if (android && canPrompt) return 'prompt';
	return '';
}

/**
 * Where a machine's frame in the app starts: the relay host's entry ticket when "Open" handed one
 * over in the fragment, otherwise the relay host's root (a reload, once the ticket is spent).
 */
function appFrameSrc(origin, hash) {
	const ticket = /^#ticket=([A-Za-z0-9_-]+)$/.exec(hash);
	return ticket ? `${origin}/__whc/enter?ticket=${ticket[1]}` : `${origin}/`;
}

(() => {
	if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

	const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
	// In the app, "Open" keeps the machine inside it rather than leaving for its relay host, which
	// is another origin: Android would show it under its browser bar.
	for (const view of document.querySelectorAll('input[name="view"]')) if (installed()) view.value = 'app';
	const frame = document.querySelector('[data-app-frame]');
	if (frame) {
		// A machine's own origin (data-src) has no ticket: it signs the user in itself.
		frame.src = frame.dataset.src || appFrameSrc(frame.dataset.origin, location.hash);
		// The ticket works once; it shouldn't linger in the address.
		if (location.hash) history.replaceState(null, '', location.pathname);
	}

	const hint = document.querySelector('[data-install-hint]');
	if (!hint) return;
	const KEY = 'whc-install-hint';
	const ua = navigator.userAgent;
	const env = {
		standalone: installed(),
		ios: /iPhone|iPad|iPod/.test(ua),
		android: /Android/.test(ua)
	};
	let closed = false;
	const dismissed = () => {
		if (closed) return true;
		try {
			return localStorage.getItem(KEY) === 'dismissed';
		} catch {
			return false;
		}
	};
	let deferred = null;

	function show() {
		const mode = installHint({ ...env, dismissed: dismissed(), canPrompt: !!deferred });
		hint.hidden = !mode;
		for (const el of hint.querySelectorAll('[data-install-when]')) el.hidden = el.dataset.installWhen !== mode;
	}

	window.addEventListener('beforeinstallprompt', (e) => {
		if (!env.android) return;
		e.preventDefault();
		deferred = e;
		show();
	});
	window.addEventListener('appinstalled', () => {
		deferred = null;
		show();
	});
	// The browser's prompt can be used once; refused, it comes back with the next page load.
	hint.querySelector('[data-install]').addEventListener('click', () => {
		const prompt = deferred;
		deferred = null;
		show();
		if (prompt) prompt.prompt().catch(() => {});
	});
	hint.querySelector('[data-install-dismiss]').addEventListener('click', () => {
		closed = true;
		try {
			localStorage.setItem(KEY, 'dismissed');
		} catch {
			// storage blocked: hidden for this page only
		}
		show();
	});
	show();
})();
