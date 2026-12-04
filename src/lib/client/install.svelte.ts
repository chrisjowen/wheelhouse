/**
 * Installing Wheelhouse as an app of its own. A browser that can install it
 * (Chrome, Edge) says so with a `beforeinstallprompt` event; the menu then
 * offers **Install Wheelhouse** (Sidebar, NavDrawer), which shows the browser's
 * own install dialog. The event can come before the app has started, so
 * app.html keeps it on `window.wheelhouseInstall` until `listen` takes it.
 * Safari and Firefox never send it: there the browser's own menu adds it
 * (Share → Add to Home Screen), and the item is never shown.
 */

interface InstallPrompt extends Event {
	prompt(): Promise<void>;
	userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

type InstallWindow = Window & { wheelhouseInstall?: InstallPrompt | null };

class Install {
	#prompt = $state<InstallPrompt | null>(null);

	/** Whether the browser offers to install Wheelhouse now. */
	get available(): boolean {
		return this.#prompt !== null;
	}

	/** Takes the browser's offer (and any it made before the app started); returns the stop. */
	listen(win: InstallWindow = window): () => void {
		const offer = (e: Event) => {
			e.preventDefault();
			this.#prompt = e as InstallPrompt;
		};
		const installed = () => {
			this.#prompt = null;
			win.wheelhouseInstall = null;
		};
		if (win.wheelhouseInstall) this.#prompt = win.wheelhouseInstall;
		win.addEventListener('beforeinstallprompt', offer);
		win.addEventListener('appinstalled', installed);
		return () => {
			win.removeEventListener('beforeinstallprompt', offer);
			win.removeEventListener('appinstalled', installed);
		};
	}

	/** Shows the browser's install dialog; the offer is used up either way. */
	async install(): Promise<boolean> {
		const p = this.#prompt;
		if (!p) return false;
		this.#prompt = null;
		await p.prompt();
		return (await p.userChoice).outcome === 'accepted';
	}
}

export const install = new Install();
