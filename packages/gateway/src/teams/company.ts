// Companies (docs/teams.md, "Companies and the Viewer role"): the organisation a team belongs to,
// and the verified email domains that count as being "at the company" for the read-only Viewer
// role on its teams' dev portals. A company is a fleet of kind 'company' (docs/design.md, "Fleets"):
// its domains are org_domains, and a domain belongs to one fleet only (org_domains' primary key), so
// two people racing to make the first team at a new domain can't split it into two companies.
// companies and company_domains are written alongside, with the same ids, only so that a gateway
// from before company fleets still reads what it always did after a rollback.
import crypto from 'node:crypto';
import type { Db } from '../db.js';
import type { OrgRole } from '../store.js';

export interface Company {
	id: string;
	name: string;
	created_by: string | null;
	created_at: number;
}

/**
 * A company fleet's slug until it can take one of its domains. The underscore keeps it clear of every
 * domain, GitHub login and team slug, as personalSlug's does.
 */
export const companySlug = (id: string) => `org_${id.replaceAll('-', '')}`;

/** The roles in a company's fleet that may change its name and domains. */
const CHANGERS: OrgRole[] = ['owner', 'admin'];

const DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/**
 * Public email providers, where anyone can have an address: never a company's domain, or everyone
 * there would read its teams' portals as a Viewer. A provider that runs the same service under many
 * country domains (hotmail.co.uk, yahoo.fr) is named once, by the name before its suffix.
 */
const PUBLIC_MAIL_NAMES = new Set([
	'hotmail', 'outlook', 'live', 'msn', 'windowslive', 'passport',
	'gmail', 'googlemail',
	'yahoo', 'ymail', 'rocketmail',
	'proton', 'protonmail', 'pm',
	'aol', 'aim', 'gmx', 'yandex', 'zoho', 'zohomail', 'fastmail', 'tutanota', 'tuta', 'tutamail', 'mailfence', 'hushmail',
	'rediffmail', 'mail', 'email', 'inbox', 'btinternet', 'virginmedia', 'libero', 'wanadoo', 'seznam', 'qq', 'naver', 'daum', 'hanmail'
]);
/** Public email providers named by their whole domain, where the name alone means something else too. */
const PUBLIC_MAIL_DOMAINS = new Set([
	'icloud.com', 'me.com', 'mac.com',
	'hey.com', 'duck.com', 'mailbox.org', 'posteo.de', 'posteo.net', 'disroot.org', 'riseup.net', 'cock.li',
	'web.de', 't-online.de', 'freenet.de', 'arcor.de', 'free.fr', 'sfr.fr', 'orange.fr', 'laposte.net', 'sky.com', 'talktalk.net', 'ntlworld.com', 'blueyonder.co.uk', 'tiscali.co.uk',
	'comcast.net', 'verizon.net', 'att.net', 'sbcglobal.net', 'bellsouth.net', 'charter.net', 'cox.net', 'earthlink.net', 'optonline.net', 'juno.com', 'netzero.net',
	'shaw.ca', 'rogers.com', 'sympatico.ca', 'bigpond.com', 'bigpond.net.au', 'optusnet.com.au', 'xtra.co.nz',
	'163.com', '126.com', 'yeah.net', 'sina.com', 'sohu.com', 'aliyun.com', 'foxmail.com',
	'rambler.ru', 'list.ru', 'bk.ru', 'ukr.net', 'interia.pl', 'wp.pl', 'o2.pl', 'onet.pl', 'abv.bg', 'centrum.cz', 'atlas.cz',
	'uol.com.br', 'bol.com.br', 'terra.com.br', 'ig.com.br'
]);
/** Second-level labels a country uses under its code, as in hotmail.co.uk and yahoo.com.au. */
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'ac', 'gov', 'ne', 'or']);

/**
 * Whether anyone can have an address at this domain: a public email provider, or one of its
 * subdomains, or GitHub's private no-reply addresses (users.noreply.github.com).
 */
export function isPublicMailDomain(domain: string): boolean {
	const labels = domain.toLowerCase().replace(/\.$/, '').split('.');
	for (let i = 0; i < labels.length - 1; i++) {
		const rest = labels.slice(i).join('.');
		if (PUBLIC_MAIL_DOMAINS.has(rest) || rest === 'noreply.github.com') return true;
	}
	// The registrable name: the label before the suffix (com, co.uk, com.au, fr...).
	const n = labels.length;
	const suffix = n >= 3 && SECOND_LEVEL.has(labels[n - 2]!) && labels[n - 1]!.length === 2 ? 2 : 1;
	const name = labels[n - suffix - 1];
	return !!name && PUBLIC_MAIL_NAMES.has(name);
}

/**
 * The domains a user's verified emails (store.ts User.emails, comma-separated) are at, as far as a
 * company goes: never a public email provider's (isPublicMailDomain), so a personal address neither
 * makes nor joins a company, nor reads one's portals as a Viewer.
 */
export function emailDomains(emails: string): string[] {
	return [
		...new Set(
			emails
				.split(',')
				.map((e) => e.trim().toLowerCase().split('@')[1])
				.filter((d): d is string => !!d && DOMAIN.test(d) && !isPublicMailDomain(d))
		)
	];
}

/** Domains typed into the company settings form: comma or space separated, checked and de-duplicated. */
export function checkDomains(raw: string): string[] | { error: string } {
	const list = [...new Set(raw.split(/[\s,]+/).map((d) => d.trim().toLowerCase()).filter(Boolean))];
	for (const d of list) if (!DOMAIN.test(d)) return { error: `"${d}" is not a domain, like acme.com.` };
	for (const d of list) if (isPublicMailDomain(d)) return { error: `${d} is a public email provider: anyone can have an address there, so it can't be a company's domain.` };
	return list;
}

export class CompanyStore {
	constructor(
		private db: Db,
		readonly now: () => number = Date.now
	) {}

	private async one<T>(sql: string, params: unknown[]): Promise<T | undefined> {
		return (await this.db.query<T>(sql, params))[0];
	}

	get(id: string) {
		return this.one<Company>("select id, name, created_by, created_at from organizations where id = $1 and kind = 'company'", [id]);
	}

	private byDomain(domain: string) {
		return this.one<Company>(
			"select o.id, o.name, o.created_by, o.created_at from org_domains d join organizations o on o.id = d.org_id where d.domain = $1 and o.kind = 'company'",
			[domain]
		);
	}

	/** A company's domains, alphabetical. */
	async domainsOf(companyId: string): Promise<string[]> {
		return (await this.db.query<{ domain: string }>('select domain from org_domains where org_id = $1 order by domain', [companyId])).map((r) => r.domain);
	}

	/** Whether any of these (verified) domains is one of the company's; never a public email provider's. */
	async hasDomain(companyId: string, domains: string[]): Promise<boolean> {
		for (const d of domains) {
			if (isPublicMailDomain(d)) continue;
			if (await this.one('select 1 from org_domains where org_id = $1 and domain = $2', [companyId, d])) return true;
		}
		return false;
	}

	/**
	 * Takes every public email provider's domain off the companies that have one (a company made from
	 * its maker's personal address, before they were refused), run at gateway start-up. A company named
	 * after such a domain takes the name of its first team instead, and a slug taken from it goes back
	 * to its stand-in. Answers what it took off.
	 */
	async dropPublicDomains(): Promise<{ companyId: string; domain: string }[]> {
		const rows = await this.db.query<{ domain: string; org_id: string }>("select d.domain, d.org_id from org_domains d join organizations o on o.id = d.org_id where o.kind = 'company'");
		const dropped = rows.filter((r) => isPublicMailDomain(r.domain)).map((r) => ({ companyId: r.org_id, domain: r.domain }));
		for (const { companyId, domain } of dropped) {
			await this.db.query('delete from org_domains where org_id = $1 and domain = $2', [companyId, domain]);
			await this.db.query('delete from company_domains where company_id = $1 and domain = $2', [companyId, domain]);
			const first = (await this.db.query<{ name: string }>('select name from teams where org_id = $1 order by created_at limit 1', [companyId]))[0];
			const name = first?.name ?? 'Company';
			await this.db.query('update organizations set name = $2 where id = $1 and name = $3', [companyId, name, domain]);
			await this.db.query('update companies set name = $2 where id = $1 and name = $3', [companyId, name, domain]);
			await this.db.query('update organizations set slug = $2 where id = $1 and slug = $3', [companyId, companySlug(companyId), domain]);
		}
		return dropped;
	}

	/** Whether this user may change the company's name and domains: an owner or admin of its fleet, which so far is whoever made it. */
	async mayChange(companyId: string, userId: string): Promise<boolean> {
		const r = await this.one<{ role: OrgRole }>('select role from org_members where org_id = $1 and user_id = $2', [companyId, userId]);
		return !!r && CHANGERS.includes(r.role);
	}

	/**
	 * The company a new team made by this user belongs to: one already at one of their verified
	 * domains, made by an earlier team's owner, or (the first team at that domain, or no verified
	 * domain at all) a new one they make themselves and own. `userId` is null only when backfilling a
	 * team whose maker's account no longer exists; the company is then made with no owner.
	 */
	async resolve(domains: string[], userId: string | null, fallbackName: string): Promise<string> {
		for (const d of domains) {
			const existing = await this.byDomain(d);
			if (existing) return existing.id;
		}
		const primary = domains[0];
		const name = primary ?? fallbackName;
		const id = crypto.randomUUID();
		const now = this.now();
		await this.db.query('insert into companies (id, name, created_by, created_at) values ($1,$2,$3,$4)', [id, name, userId, now]);
		await this.db.query("insert into organizations (id, slug, name, kind, created_by, created_at) values ($1,$2,$3,'company',$4,$5)", [
			id,
			companySlug(id),
			name,
			userId,
			now
		]);
		if (primary) {
			try {
				await this.db.query('insert into org_domains (domain, org_id) values ($1,$2)', [primary, id]);
			} catch (err) {
				if ((err as { code?: string }).code !== '23505') throw err;
				// Someone else just made the company for this domain first: use theirs, not a second one.
				await this.db.query('delete from organizations where id = $1', [id]);
				await this.db.query('delete from companies where id = $1', [id]);
				const existing = await this.byDomain(primary);
				if (existing) return existing.id;
				throw err;
			}
			await this.db.query('insert into company_domains (domain, company_id) values ($1,$2) on conflict do nothing', [primary, id]);
			await this.claimDomainSlugs(id);
		}
		if (userId) await this.db.query("insert into org_members (org_id, user_id, role, joined_at) values ($1,$2,'owner',$3)", [id, userId, now]);
		return id;
	}

	/**
	 * Renames a company and replaces its domains; 'taken' when another fleet already has one of
	 * them. Checked before anything is deleted, so a refused change leaves the old domains in place
	 * rather than dropping them and then failing to put the new ones in.
	 */
	async setDomains(id: string, name: string, domains: string[]): Promise<'ok' | 'taken'> {
		for (const d of domains) {
			const owner = await this.one<{ org_id: string }>('select org_id from org_domains where domain = $1', [d]);
			if (owner && owner.org_id !== id) return 'taken';
		}
		await this.db.query('update organizations set name = $2 where id = $1', [id, name]);
		await this.db.query('update companies set name = $2 where id = $1', [id, name]);
		await this.db.query('delete from org_domains where org_id = $1', [id]);
		await this.db.query('delete from company_domains where company_id = $1', [id]);
		for (const d of domains) {
			await this.db.query('insert into org_domains (domain, org_id) values ($1,$2)', [d, id]);
			await this.db.query('insert into company_domains (domain, company_id) values ($1,$2) on conflict do nothing', [d, id]);
		}
		return 'ok';
	}

	/**
	 * Company fleets for everything from before them (docs/design.md, "Fleets"), run at gateway
	 * start-up: each company becomes a fleet with the same id, name and maker, who owns it; its domains
	 * become the fleet's; its teams belong to it; and everyone on one of its teams is a Member of it.
	 * Safe to re-run: every company fleet's name and domains are kept in step with its company row,
	 * not just a newly-made one's, so edits a gateway from before company fleets makes meanwhile (for
	 * instance during the rollback window in docs/deploy.md, "Rolling back") are picked up on the next
	 * start-up, domains removed the old way included.
	 */
	async backfillOrgs(): Promise<void> {
		const made = await this.db.query<{ id: string; created_by: string | null; created_at: number }>(
			`insert into organizations (id, slug, name, kind, created_by, created_at)
			 select c.id, 'org_' || replace(c.id::text, '-', ''), c.name, 'company', c.created_by, c.created_at
			 from companies c where not exists (select 1 from organizations o where o.id = c.id)
			 on conflict do nothing returning id, created_by, created_at`
		);
		for (const o of made.filter((m) => m.created_by)) {
			await this.db.query(
				`insert into org_members (org_id, user_id, role, joined_at) values ($1, $2, 'owner', $3) on conflict do nothing`,
				[o.id, o.created_by, o.created_at]
			);
		}
		await this.db.query(
			`update organizations o set name = c.name from companies c
			 where c.id = o.id and o.kind = 'company' and o.name is distinct from c.name`
		);
		await this.db.query(
			`delete from org_domains
			 where org_id in (select id from organizations where kind = 'company')
			   and not exists (select 1 from company_domains cd where cd.company_id = org_domains.org_id and cd.domain = org_domains.domain)`
		);
		await this.db.query(
			`insert into org_domains (domain, org_id)
			 select cd.domain, cd.company_id from company_domains cd
			 join organizations o on o.id = cd.company_id and o.kind = 'company'
			 on conflict do nothing`
		);
		await this.claimDomainSlugs();
		await this.db.query('update teams set org_id = company_id where org_id is null and company_id is not null');
		await this.db.query(
			`insert into org_members (org_id, user_id, role, joined_at)
			 select t.org_id, m.user_id, 'member', min(m.joined_at) from team_members m join teams t on t.id = m.team_id
			 where t.org_id is not null group by t.org_id, m.user_id
			 on conflict do nothing`
		);
	}

	/**
	 * Names a company fleet (or, with none given, every one) still on its stand-in slug after the first
	 * of its domains, alphabetically, while no other fleet has that name. A later change of domains
	 * doesn't rename it.
	 */
	private async claimDomainSlugs(id?: string): Promise<void> {
		try {
			await this.db.query(
				`update organizations o set slug = d.domain
				 from (select org_id, min(domain) as domain from org_domains group by org_id) d
				 where d.org_id = o.id and o.kind = 'company' and ($1::uuid is null or o.id = $1)
				   and o.slug = 'org_' || replace(o.id::text, '-', '')
				   and not exists (select 1 from organizations x where x.slug = d.domain)`,
				[id ?? null]
			);
		} catch (err) {
			// Taken in the same instant: keep the stand-in.
			if ((err as { code?: string }).code !== '23505') throw err;
		}
	}
}
