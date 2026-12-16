import { nearest, type Dir } from '$lib/tv';

/**
 * The TV's pointer: one focused element, moved with the D-pad (lib/tv.ts
 * `nearest`). Anything marked `data-f` can take focus; it gets the `on` class
 * and a bubbling `tvfocus` event, so a tab can select itself as focus reaches
 * it. Entering a group (`data-group`, such as one row of the Bridge) returns
 * to where focus last was in it, as Google TV's rows do; the left rail is
 * entered and left only sideways. The open layers (`data-layer`) hold focus
 * inside the top one. Scroll containers (`data-scroll="x"` or `"y"`, with
 * `data-pad`) keep the focused element in view.
 */
export class TvFocus {
	focused: HTMLElement | null = null;
	private memory = new Map<string, HTMLElement>();

	constructor(
		private root: () => HTMLElement | null,
		/** The open layers, top last. */
		private layers: () => string[],
		/** The screen showing, for the memory of where focus was on it. */
		private screen: () => string
	) {}

	private scope(): HTMLElement | null {
		const root = this.root();
		const top = this.layers().at(-1);
		return top ? (root?.querySelector<HTMLElement>(`[data-layer="${top}"]`) ?? null) : root;
	}

	/** What can take focus now: in the top layer, or on the screen showing and the rail. */
	focusables(): HTMLElement[] {
		const scope = this.scope();
		if (!scope) return [];
		return [...scope.querySelectorAll<HTMLElement>('[data-f]')].filter(
			(e) =>
				e.getClientRects().length > 0 &&
				!e.closest('[data-hidden]') &&
				(this.layers().length > 0 || !e.closest('[data-layer]'))
		);
	}

	set(el: HTMLElement | null, quiet = false) {
		if (!el) return;
		if (this.focused && this.focused !== el) this.focused.classList.remove('on');
		this.focused = el;
		el.classList.add('on');
		const group = el.closest<HTMLElement>('[data-group]');
		if (group?.dataset.group) this.memory.set(group.dataset.group, el);
		if (!el.closest('[data-rail]') && !this.layers().length)
			this.memory.set(`screen:${this.screen()}`, el);
		el.dispatchEvent(new CustomEvent('tvfocus', { bubbles: true }));
		if (!quiet) this.reveal(el);
	}

	/** Where focus lands on the screen or layer showing: where it last was, else the first thing. */
	first(): HTMLElement | null {
		const all = this.focusables();
		if (!this.layers().length) {
			const m = this.memory.get(`screen:${this.screen()}`);
			if (m && all.includes(m)) return m;
			return all.find((e) => !e.closest('[data-rail]')) ?? all[0] ?? null;
		}
		return all.find((e) => e.hasAttribute('data-first')) ?? all[0] ?? null;
	}

	/** Back from the rail to where focus was on the screen. */
	leaveRail() {
		this.set(this.first());
	}

	inRail = () => !!this.focused?.closest('[data-rail]');

	move(dir: Dir): boolean {
		const all = this.focusables();
		if (!this.focused || !all.includes(this.focused)) {
			this.set(this.first());
			return true;
		}
		const from = this.focused;
		const inRail = this.inRail();
		// Up and down never jump into or out of the rail: only left and right do.
		const cands = all.filter(
			(e) =>
				e !== from && (dir === 'left' || dir === 'right' || !!e.closest('[data-rail]') === inRail)
		);
		const i = nearest(
			from.getBoundingClientRect(),
			cands.map((e) => e.getBoundingClientRect()),
			dir
		);
		if (i < 0) {
			this.bump(dir);
			return false;
		}
		let best = cands[i];
		const gFrom = from.closest<HTMLElement>('[data-group]');
		const gTo = best.closest<HTMLElement>('[data-group]');
		if (gTo && gTo !== gFrom && gTo.dataset.group) {
			const m = this.memory.get(gTo.dataset.group);
			if (m && all.includes(m)) best = m;
			if (gTo.hasAttribute('data-rail'))
				best = gTo.querySelector<HTMLElement>('.cur[data-f]') ?? best;
		}
		if (inRail && !best.closest('[data-rail]')) {
			const m = this.memory.get(`screen:${this.screen()}`);
			if (m && all.includes(m)) best = m;
		}
		this.set(best);
		return true;
	}

	private bump(dir: Dir) {
		const el = this.focused;
		if (!el?.animate) return;
		const d = dir === 'left' ? -6 : dir === 'right' ? 6 : 0;
		const v = dir === 'up' ? -6 : dir === 'down' ? 6 : 0;
		el.animate([{ translate: '0 0' }, { translate: `${d}px ${v}px` }, { translate: '0 0' }], {
			duration: 160
		});
	}

	/** Scroll each `data-scroll` container around `el` so it shows, with its padding. */
	reveal(el: HTMLElement) {
		const scale = el.getBoundingClientRect().width / (el.offsetWidth || 1) || 1;
		for (let p = el.parentElement; p && p !== this.root(); p = p.parentElement) {
			const axis = p.dataset.scroll;
			if (!axis) continue;
			const pr = p.getBoundingClientRect();
			const er = el.getBoundingClientRect();
			const pad = Number(p.dataset.pad ?? 80) * scale;
			if (axis === 'x') {
				if (er.left < pr.left + pad)
					p.scrollBy({ left: (er.left - pr.left - pad) / scale, behavior: 'smooth' });
				else if (er.right > pr.right - pad)
					p.scrollBy({ left: (er.right - pr.right + pad) / scale, behavior: 'smooth' });
			} else if (er.top < pr.top + pad)
				p.scrollBy({ top: (er.top - pr.top - pad) / scale, behavior: 'smooth' });
			else if (er.bottom > pr.bottom - pad)
				p.scrollBy({ top: (er.bottom - pr.bottom + pad) / scale, behavior: 'smooth' });
		}
	}

	/** Forget the focused element when it leaves the page (a re-render), keeping its place. */
	refresh() {
		if (this.focused && !this.focused.isConnected) {
			this.focused = null;
			this.set(this.first(), true);
		}
	}
}
