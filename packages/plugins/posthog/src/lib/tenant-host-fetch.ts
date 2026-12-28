import * as http from 'http';
import axios, { AxiosResponse } from 'axios';
import type { PostHogOptions } from 'posthog-node';
import { createSsrfSafeHttpsAgent } from '@gauzy/core';
import { getUnsafeOutboundUrlReason } from '@gauzy/utils';

/**
 * How events reach a PostHog host that a tenant set in its own monitoring settings.
 *
 * The API connects to that host, so it must be a public one: otherwise a tenant admin could point it at the cloud
 * metadata service or at any port of the installation's network. The installation's own host (environment variables or
 * global settings) is the operator's choice and is not held to this. An installation whose tenants use a PostHog on a
 * private network sets `GAUZY_POSTHOG_ALLOW_PRIVATE_NETWORK=true`.
 */

type PosthogFetch = NonNullable<PostHogOptions['fetch']>;
type PosthogBody = NonNullable<Parameters<PosthogFetch>[1]['body']>;

/** PostHog answers an ingestion request with a few bytes. */
const MAX_RESPONSE_BYTES = 1024 * 1024;

const MAX_REDIRECTS = 5;

const httpsAgent = createSsrfSafeHttpsAgent();
const httpAgent = new http.Agent({ lookup: httpsAgent.options.lookup });

/**
 * Whether this installation lets its tenants use a PostHog host on a private network.
 *
 * @param env - The environment, read per call.
 */
export function allowsPrivatePosthogHosts(env: NodeJS.ProcessEnv = process.env): boolean {
	return env['GAUZY_POSTHOG_ALLOW_PRIVATE_NETWORK'] === 'true';
}

/**
 * Why a tenant's PostHog host may not be used, or null when it may.
 *
 * @param url - The host as the tenant set it, or a URL on it.
 */
export function refusalForPosthogUrl(url: string | undefined): string | null {
	return getUnsafeOutboundUrlReason(url ?? '', { allowHttp: true });
}

function assertAllowedUrl(url: string): void {
	const refusal = refusalForPosthogUrl(url);
	if (refusal) {
		throw new Error(`PostHog request refused: ${refusal}`);
	}
}

/** A literal address in a redirect never reaches the agents' DNS lookup, so each hop is checked here too. */
export function assertAllowedRedirect(options: Record<string, unknown>): void {
	assertAllowedUrl(String(options['href']));
}

async function toBuffer(body: PosthogBody): Promise<Buffer> {
	if (body instanceof Blob) {
		const bytes = await body.arrayBuffer();
		return Buffer.from(bytes);
	}
	return Buffer.from(body);
}

/**
 * The `fetch` of a PostHog client whose host a tenant chose: it only connects to public addresses, checked on the
 * address the socket connects to and again on every redirect.
 */
export const fetchFromTenantHost: PosthogFetch = async (url, options) => {
	assertAllowedUrl(url);

	const data = options.body ? await toBuffer(options.body) : undefined;
	const response: AxiosResponse<string> = await axios.request({
		url,
		method: options.method,
		headers: options.headers,
		data,
		signal: options.signal,
		httpAgent,
		httpsAgent,
		proxy: false,
		maxRedirects: MAX_REDIRECTS,
		beforeRedirect: assertAllowedRedirect,
		maxContentLength: MAX_RESPONSE_BYTES,
		responseType: 'text',
		transformResponse: (body) => body,
		validateStatus: () => true
	});

	return {
		status: response.status,
		text: async () => response.data,
		json: async () => JSON.parse(response.data),
		headers: {
			get: (name: string) => {
				const value = response.headers[name.toLowerCase()];
				return value === undefined ? null : String(value);
			}
		}
	};
};
