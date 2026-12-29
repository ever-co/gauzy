import { lookup } from 'node:dns';
import { lookup as resolve } from 'node:dns/promises';
import { connect, isIP, LookupFunction, Socket } from 'node:net';
import { Logger } from '@nestjs/common';
import { environment } from '@gauzy/config';
import { isRefusedAddress } from '../webhook/webhook-endpoint-policy';

/**
 * Which mail servers a tenant's own SMTP settings may send the API to.
 *
 * A tenant's admin names the server, and the API connects to it: to validate the settings, and for every mail. So it
 * must have a public address, as a webhook's endpoint must (see `webhook-endpoint-policy.ts`). The installation's own
 * `MAIL_*` settings are the operator's and are never held to this, and a tenant may name that same server.
 *
 * Settings saved before this rule go on working on a private network ({@link mailSocketFor}).
 */

/** The opt-out, for an installation whose tenants use mail servers on its own network. */
export const ALLOW_PRIVATE_MAIL_SERVERS_ENV = 'GAUZY_SMTP_ALLOW_PRIVATE_NETWORK';

export const MAIL_SERVER_REFUSAL =
	'The mail server must have a public address. ' +
	`An installation that uses mail servers on its own network sets ${ALLOW_PRIVATE_MAIL_SERVERS_ENV}=true.`;

/** The special-use suffixes a public host never carries. */
const REFUSED_SUFFIXES: readonly string[] = ['.local', '.localhost', '.internal', '.home.arpa', '.onion'];

/** The error code of a connection this rule refused. */
const REFUSED_CODE = 'EMAILSERVERREFUSED';

/** What nodemailer asks for a connection of ours with (its `getSocket` option). */
export type MailSocketOpener = (
	options: { host?: string; port?: number | string; connectionTimeout?: number },
	callback: (error: Error | null, socketOptions?: { connection: Socket }) => void
) => void;

/** The part of a tenant's SMTP settings this rule reads. */
export interface ITenantMailServer {
	id?: string;
	host?: string;
	isPublicHostOnly?: boolean;
}

const logger = new Logger('MailServerPolicy');
/** The settings a warning was written for, so that each gets one in the life of a process. */
const warned = new Set<string>();

function normalized(host?: string): string {
	const name = (host ?? '').trim().toLowerCase();
	const [address] = name.replace(/^\[|\]$/g, '').split('%');
	return address.replace(/\.$/, '');
}

/** Whether the rule leaves this host alone: the operator opted out, or uses the server too. */
function isAllowedByOperator(host?: string): boolean {
	if (process.env[ALLOW_PRIVATE_MAIL_SERVERS_ENV] === 'true') {
		return true;
	}
	const own = normalized(environment.smtpConfig?.host);
	return !!own && own === normalized(host);
}

/** Whether the host is one by its name alone, before anything is resolved. */
function isPrivateName(host?: string): boolean {
	const name = normalized(host);
	if (isIP(name)) {
		return isRefusedAddress(name);
	}
	const isSingleLabel = !name.includes('.');
	return isSingleLabel || REFUSED_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

/** Whether the host has a private address now. A name that does not resolve has none: the server may be down. */
async function hasPrivateAddress(host?: string): Promise<boolean> {
	if (isPrivateName(host)) {
		return true;
	}
	try {
		const answers = await resolve(normalized(host), { all: true });
		return answers.some(({ address }) => isRefusedAddress(address));
	} catch {
		return false;
	}
}

/** Why a mail server may not be saved or tried, or undefined. The connection applies the rule again. */
export async function refusalForMailServer(host?: string): Promise<string | undefined> {
	if (isAllowedByOperator(host)) {
		return undefined;
	}
	const isPrivate = await hasPrivateAddress(host);
	return isPrivate ? MAIL_SERVER_REFUSAL : undefined;
}

function refused(): Error {
	return Object.assign(new Error(MAIL_SERVER_REFUSAL), { code: REFUSED_CODE });
}

/** Decides on the address a connection is about to be made to: an error refuses it. */
type AddressJudge = (isPrivate: boolean) => Error | undefined;

const publicOnly: AddressJudge = (isPrivate) => (isPrivate ? refused() : undefined);

/** The lookup of the connection itself, so the address that is judged is the one connected to. */
function judgedLookup(judge: AddressJudge): LookupFunction {
	return (hostname, options, callback) => {
		lookup(hostname, { ...options, all: true }, (error, answers) => {
			if (error) {
				callback(error, '');
				return;
			}
			const isPrivate = isPrivateName(hostname) || answers.some(({ address }) => isRefusedAddress(address));
			const refusal = judge(isPrivate);
			if (refusal) {
				callback(refusal, '');
				return;
			}
			if (options.all) {
				callback(null, answers);
				return;
			}
			callback(null, answers[0].address, answers[0].family);
		});
	};
}

/** A failed connection as nodemailer words it: the retry of a mail reads these fields. */
function connectionError(error: NodeJS.ErrnoException): Error {
	if (error.code === REFUSED_CODE) {
		return error;
	}
	return Object.assign(error, { originalCode: error.code, code: 'ESOCKET', command: 'CONN' });
}

function openerWith(judge: AddressJudge): MailSocketOpener {
	return (options, callback) => {
		// An address is connected to without a lookup, so it is judged here.
		const isAddress = isIP(normalized(options.host)) !== 0;
		const refusal = isAddress ? judge(isPrivateName(options.host)) : undefined;
		if (refusal) {
			callback(refusal);
			return;
		}
		const socket = connect({ host: options.host, port: Number(options.port), lookup: judgedLookup(judge) });
		const fail = (error: NodeJS.ErrnoException) => {
			socket.destroy();
			callback(connectionError(error));
		};
		const onTimeout = () => fail(Object.assign(new Error('Connection timeout'), { code: 'ETIMEDOUT' }));
		socket.once('error', fail);
		socket.setTimeout(options.connectionTimeout ?? 0, onTimeout);
		socket.once('connect', () => {
			socket.removeListener('error', fail);
			socket.setTimeout(0);
			socket.removeListener('timeout', onTimeout);
			callback(null, { connection: socket });
		});
	};
}

/** Opens the connection to a tenant's mail server, at a public address only. */
export const openPublicMailSocket: MailSocketOpener = openerWith(publicOnly);

function warnOnce(server: ITenantMailServer): void {
	const key = server.id ?? normalized(server.host);
	if (warned.has(key)) {
		return;
	}
	warned.add(key);
	logger.warn(
		`The SMTP settings ${key} name a mail server on a private network. They were saved before this was refused and ` +
			`go on working; set ${ALLOW_PRIVATE_MAIL_SERVERS_ENV}=true to allow it for new settings too.`
	);
}

/** Lets older settings use a private network until their server is seen at a public address. */
function judgeOlder(server: ITenantMailServer, holdToRule?: () => Promise<unknown>): AddressJudge {
	let isHeld = false;
	return (isPrivate) => {
		if (isHeld) {
			return publicOnly(isPrivate);
		}
		if (isPrivate) {
			warnOnce(server);
			return undefined;
		}
		isHeld = true;
		holdToRule?.().catch((error) => logger.warn(`Could not hold SMTP settings to the rule: ${error?.message}`));
		return undefined;
	};
}

/**
 * How to connect to the mail server of a tenant's settings: with the opener returned, or as nodemailer does by itself.
 *
 * Settings saved before the rule may be on a private network, and go on. Once their server is seen at a public address
 * they are held to the rule like the others (`holdToRule`), so pointing the name elsewhere later changes nothing.
 *
 * @param server - The settings.
 * @param holdToRule - Records that these settings are held to the rule from now on.
 */
export function mailSocketFor(
	server: ITenantMailServer,
	holdToRule?: () => Promise<unknown>
): MailSocketOpener | undefined {
	if (isAllowedByOperator(server.host)) {
		return undefined;
	}
	return server.isPublicHostOnly ? openPublicMailSocket : openerWith(judgeOlder(server, holdToRule));
}
