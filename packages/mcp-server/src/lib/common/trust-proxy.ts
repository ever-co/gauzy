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
