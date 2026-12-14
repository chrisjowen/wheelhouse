// Mail the gateway sends (docs/deploy.md, "Mail"): for now only email sign-in's links, to confirm an
// address and to reset a password. SMTP in production; a local preview may log them instead.
import type { Transporter } from 'nodemailer';

export interface Mail {
	to: string;
	subject: string;
	text: string;
}

export interface Mailer {
	send(mail: Mail): Promise<void>;
}

export type MailConfig =
	| {
			kind: 'smtp';
			host: string;
			port: number;
			/** TLS from the first byte (port 465); otherwise STARTTLS, required except on a loopback relay. */
			secure: boolean;
			user?: string;
			password?: string;
			/** The From header: an address, or `Name <address>`. */
			from: string;
	  }
	/** A local preview only (config.ts): mail is printed, and kept for its outbox page, not sent. */
	| { kind: 'log'; from: string };

const loopback = (host: string) => host === 'localhost' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);

export class SmtpMailer implements Mailer {
	private transport?: Promise<Transporter>;

	constructor(private c: Extract<MailConfig, { kind: 'smtp' }>) {}

	/** nodemailer loads with the first mail, so a gateway that sends none never needs it. */
	private async connect(): Promise<Transporter> {
		const c = this.c;
		const { default: nodemailer } = await import('nodemailer');
		return nodemailer.createTransport({
			host: c.host,
			port: c.port,
			secure: c.secure,
			requireTLS: !c.secure && !loopback(c.host),
			...(c.user ? { auth: { user: c.user, pass: c.password ?? '' } } : {}),
			// Mail is one short message at a time: give up rather than hold a request open.
			connectionTimeout: 10_000,
			greetingTimeout: 10_000,
			socketTimeout: 20_000,
			disableFileAccess: true,
			disableUrlAccess: true
		});
	}

	async send(mail: Mail): Promise<void> {
		this.transport ??= this.connect();
		await (await this.transport).sendMail({ from: this.c.from, to: mail.to, subject: mail.subject, text: mail.text });
	}
}

/** What a local preview sent, newest first: its outbox page (/dev/mail) shows them. */
export class LogMailer implements Mailer {
	readonly sent: (Mail & { at: number })[] = [];

	async send(mail: Mail): Promise<void> {
		this.sent.unshift({ ...mail, at: Date.now() });
		this.sent.length = Math.min(this.sent.length, 50);
		console.log(`mail (not sent, WHC_MAIL=log) to ${mail.to}: ${mail.subject}\n${mail.text}`);
	}
}

export function createMailer(c: MailConfig): Mailer {
	return c.kind === 'log' ? new LogMailer() : new SmtpMailer(c);
}
