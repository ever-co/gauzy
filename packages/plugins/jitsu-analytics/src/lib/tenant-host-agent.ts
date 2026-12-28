import * as http from 'http';
import { createSsrfSafeHttpsAgent } from '@gauzy/core';
import { getUnsafeOutboundUrlReason } from '@gauzy/utils';

const httpsAgent = createSsrfSafeHttpsAgent();
const httpAgent = new http.Agent({ lookup: httpsAgent.options.lookup });

/**
 * Whether this installation lets its tenants use a Jitsu host on a private network.
 *
 * @param env - The environment, read per call.
 */
export function allowsPrivateJitsuHosts(env: NodeJS.ProcessEnv = process.env): boolean {
	return env['GAUZY_JITSU_ALLOW_PRIVATE_NETWORK'] === 'true';
}

/**
 * The agent of a request to the Jitsu host a tenant set in its own settings: the API connects to that host, so it must
 * be a public one. `node-fetch` asks for the agent of every hop, redirects included, which holds a literal address to
 * the rule; a name is held to it by the agents' DNS lookup, on the address the socket connects to.
 *
 * @param url - The URL of the hop.
 */
export function tenantHostAgent(url: URL): http.Agent {
	const refusal = getUnsafeOutboundUrlReason(url.href, { allowHttp: true });
	if (refusal) {
		throw new Error(`Jitsu request refused: ${refusal}`);
	}
	return url.protocol === 'https:' ? httpsAgent : httpAgent;
}
