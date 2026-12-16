import { PRODUCT } from '../ever-connect.constants';
import { createEverPlatformClient } from '../sdk';
import type { ConsultationIssuer } from './consultation';

type Issue = (
	link: string,
	person: { local: { member_id: string } },
	authority: { instanceToken: string; apiUrl: string }
) => Promise<unknown>;

/** Use a separate, explicitly approved installation credential for each consultation. */
export function sdkIssuer(version: string): ConsultationIssuer {
	return async (grant, transport, signal) => {
		try {
			signal.throwIfAborted();
			const client = createEverPlatformClient({
				baseUrl: grant.platformOrigin,
				userAgentProduct: { product: PRODUCT, version },
				timeouts: { writeMs: 8000 },
				fetch: (url, options) => {
					signal.throwIfAborted();
					return transport(url, {
						...options,
						signal: options?.signal ? AbortSignal.any([signal, options.signal]) : signal,
						cache: 'no-store',
						credentials: 'omit',
						redirect: 'error'
					});
				}
			});
			// A client installed before the token operation must never trigger a second transport.
			const links = client.instances.tenantLinks as { siAppToken?: Issue };
			if (typeof links.siAppToken !== 'function') throw new Error();
			const reply = await links.siAppToken(
				grant.linkId,
				{ local: { member_id: grant.memberId } },
				{ instanceToken: grant.credential, apiUrl: grant.apiOrigin }
			);
			signal.throwIfAborted();
			return reply;
		} catch {
			throw new Error('company_consultation_unavailable');
		}
	};
}
