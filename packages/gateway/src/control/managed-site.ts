import type { AccessForm } from './access.js';

interface SiteLinks {
	origin: string;
	signIn: string;
	/** The ways of signing in this gateway has, in words: "GitHub, Google or your email". */
	ways?: string;
}

export interface ManagedSite {
	mediaDirectory: string;
	staticDirectory: string;
	page(url: URL, links: SiteLinks): { html: string; frameSrc?: string } | undefined;
	accessPage(opts: SiteLinks & { sent?: boolean; form?: AccessForm; error?: string }): string;
}
