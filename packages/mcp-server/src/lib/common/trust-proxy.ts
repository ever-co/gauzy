import express, { Request } from 'express';
import type { IncomingMessage } from 'node:http';

/** The proxies trusted in production when none are configured: the one that connects to this server, as in the API. */
export const DEFAULT_PROXY_HOPS = 1;

/**
 * Express's `trust proxy` setting, which decides whose `X-Forwarded-For` entry is the client's address.
 *
 * Trusting every proxy made it the first entry, which the client writes itself, so each request could count against a
 * rate limit of its own.
 *
 * @param trustedProxies - `MCP_TRUSTED_PROXIES`: how many proxies are in front, or their addresses.
 * @returns The setting, or undefined to leave Express's own (no proxy).
 */
export function trustProxySetting(
	trustedProxies: readonly string[] = [],
	isProduction: boolean = process.env.NODE_ENV === 'production'
): number | string[] | undefined {
	const proxies = trustedProxies.map((proxy) => proxy.trim()).filter(Boolean);
	const [first] = proxies;
	const isNumberOfHops = proxies.length === 1 && /^\d+$/.test(first);
	if (isNumberOfHops) {
		return Number(first);
	}
	if (proxies.length > 0) {
		return proxies;
	}
	return isProduction ? DEFAULT_PROXY_HOPS : undefined;
}

/** An address without the IPv6 form of an IPv4 one. */
export function plainAddress(address: string | undefined): string {
	return address?.replace(/^::ffff:/, '') || 'unknown';
}

/**
 * The address of the client a request is from: Express's `req.ip`, which follows the `trust proxy` setting. A trusted
 * proxy may name the client in `X-Real-IP` alone.
 */
export function clientAddress(req: Request): string {
	const isTrusted = req.app.get('trust proxy fn') as (address: string, hop: number) => boolean;
	const realAddress = req.get('X-Real-IP')?.trim();
	const isForwarded = req.get('X-Forwarded-For') !== undefined;
	if (realAddress && !isForwarded && isTrusted(req.socket.remoteAddress ?? '', 0)) {
		return plainAddress(realAddress);
	}
	return plainAddress(req.ip);
}

/**
 * The same address for a WebSocket's upgrade request, which Express does not see. No proxy is trusted unless one is
 * configured (`MCP_WS_TRUSTED_PROXIES`), and an entry that is no address is left out.
 */
export function upgradeAddressReader(trustedProxies: readonly string[] = []): (request: IncomingMessage) => string {
	const app = express();
	const setting = trustProxySetting(trustedProxies.filter(isProxyEntry), false);
	if (setting !== undefined) {
		app.set('trust proxy', setting);
	}
	return ({ headers, socket }) => {
		const request = Object.create(app.request, { headers: { value: headers }, socket: { value: socket } });
		return clientAddress(request);
	};
}

function isProxyEntry(entry: string): boolean {
	try {
		express().set('trust proxy', trustProxySetting([entry], false));
		return true;
	} catch {
		return false;
	}
}
