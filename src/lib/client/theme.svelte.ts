import { reducedMotion } from '$lib/motion';

/**
 * Light or dark: app.html applies the saved choice before first paint, and the
 * header's switch (on a phone, the More page's) changes it and saves it.
 */
export const theme = $state({ dark: false });

/** Where the choice is kept; app.html reads it before first paint. */
const THEME_KEY = 'wheelhouse-theme';

/** The phone's status and navigation bar colours, as app.html's theme-color tags give them. */
export const BAR = { dark: '#0a1016', light: '#fbfaf6' } as const;

/** Paints the browser's bars (and its own controls) in the chosen theme, whatever the OS says. */
export function paintBars(dark: boolean) {
	document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
	for (const m of document.querySelectorAll('meta[name="theme-color"]'))
		m.setAttribute('content', dark ? BAR.dark : BAR.light);
}

/** Reads the theme app.html applied; called once the page runs. */
export function readTheme() {
	theme.dark = document.documentElement.classList.contains('dark');
}

export function toggleTheme(e?: MouseEvent) {
	const next = !theme.dark;
	const apply = () => {
		theme.dark = next;
		document.documentElement.classList.toggle('dark', next);
		paintBars(next);
	};
	// The new theme opens as a circle from the switch.
	if (!document.startViewTransition || reducedMotion() || !e) apply();
	else {
		const x = e.clientX || innerWidth - 40;
		const y = e.clientY || 28;
		const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
		void document.startViewTransition(apply).ready.then(() =>
			document.documentElement.animate(
				{ clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
				{
					duration: 520,
					easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
					pseudoElement: '::view-transition-new(root)'
				}
			)
		);
	}
	try {
		localStorage.setItem(THEME_KEY, next ? 'dark' : 'light');
	} catch {
		// storage unavailable; the choice lasts for this page only
	}
}

/** The saved choice: light, dark, or the device's own (nothing saved). */
export type ThemeChoice = 'light' | 'dark' | 'system';

export function themeChoice(): ThemeChoice {
	try {
		const t = localStorage.getItem(THEME_KEY);
		return t === 'dark' || t === 'light' ? t : 'system';
	} catch {
		return 'system';
	}
}

const systemDark = () => matchMedia('(prefers-color-scheme: dark)').matches;

/** Draw the page in `choice`: the device's own scheme, and its bar colours, for `system`. */
function apply(choice: ThemeChoice) {
	const dark = choice === 'system' ? systemDark() : choice === 'dark';
	theme.dark = dark;
	document.documentElement.classList.toggle('dark', dark);
	if (choice !== 'system') return paintBars(dark);
	document.documentElement.style.colorScheme = '';
	for (const m of document.querySelectorAll('meta[name="theme-color"]'))
		m.setAttribute('content', m.getAttribute('media')?.includes('dark') ? BAR.dark : BAR.light);
}

/**
 * Save Light, Dark or Match my device (the simple phone view's Appearance), the same
 * setting the header's switch changes, so the full and simple views stay in step.
 */
export function setThemeChoice(choice: ThemeChoice) {
	try {
		if (choice === 'system') localStorage.removeItem(THEME_KEY);
		else localStorage.setItem(THEME_KEY, choice);
	} catch {
		// storage unavailable; the choice lasts for this page only
	}
	apply(choice);
}

/**
 * While nothing is saved, follow the device as its dark mode turns on and off; and
 * take a choice made in another tab. Returns a stop function.
 */
export function followTheme(): () => void {
	const media = matchMedia('(prefers-color-scheme: dark)');
	const onmedia = () => {
		if (themeChoice() === 'system') apply('system');
	};
	const onstorage = (e: StorageEvent) => {
		if (e.key === THEME_KEY || e.key === null) apply(themeChoice());
	};
	media.addEventListener('change', onmedia);
	addEventListener('storage', onstorage);
	return () => {
		media.removeEventListener('change', onmedia);
		removeEventListener('storage', onstorage);
	};
}
