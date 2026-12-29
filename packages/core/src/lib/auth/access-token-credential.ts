import { CredentialKind, ICredentialRef } from '@gauzy/contracts';
import { readOAuthAppTokenGrant } from './oauth-app-scope';
import { readUserApiTokenClaim } from './user-api-token/user-api-token-session';

/**
 * The credential an access token stands for: the personal API token it was exchanged for, or the application it was
 * issued to.
 *
 * @param payload The token's payload, verified by the caller.
 * @returns The credential. An application is named by its public `clientId`, the only name its tokens carry. Nothing
 * for a person's own session.
 */
export function credentialOfAccessToken(payload: unknown): ICredentialRef | undefined {
	const grant = readOAuthAppTokenGrant(payload);
	if (grant) {
		return { kind: CredentialKind.OAUTH_CLIENT, id: grant.clientId };
	}
	const apiTokenId = readUserApiTokenClaim(payload);
	if (apiTokenId) {
		return { kind: CredentialKind.USER_API_TOKEN, id: apiTokenId };
	}
	return undefined;
}
