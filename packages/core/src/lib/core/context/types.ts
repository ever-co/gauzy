import { ID, IUser, LanguagesEnum, PermissionsEnum } from "@gauzy/contracts";
import type { IOAuthAppTokenGrant } from "../../auth/oauth-app-scope";

/**
 * Represents a serialized version of a request context.
 */
export type SerializedRequestContext = {
    _req?: any;               // Serialized request object
    _languageCode?: LanguagesEnum;  // Serialized language code
    _isAuthorized?: boolean;  // Serialized authorization status
};

/**
 * What the contributors bound to `AUTHORIZATION_STATE_CONTRIBUTORS` made of a user's permissions.
 */
export interface IPermissionContribution {
    /** The permissions a contributor gave the user, whether or not their role grants them as well. */
    readonly added: readonly string[];
    /** The only permissions the user may hold, or `null` when no contributor narrows them. */
    readonly ceiling: readonly string[] | null;
}

/**
 * The user object attached to the request by `JwtStrategy` (and by the guards that authenticate a
 * caller themselves, such as `RegisterAuthorizationGuard`).
 *
 * It carries the DATABASE state of the caller, not the claims of their token: `role` is the role the
 * user holds right now and `permissions` are that role's currently enabled permissions. Authorization
 * must be decided from these — a token's `role` / `permissions` claims are frozen at issuance and stay
 * valid for the token's whole lifetime after a demotion.
 */
export interface IAuthenticatedUser extends IUser {
    /**
     * Enabled permissions of the user's CURRENT role, resolved from the database per request. For a request
     * authenticated by a third-party OAuth-app token, only those its approved scopes allow (see `oauthApp`).
     * With an `AUTHORIZATION_STATE_CONTRIBUTORS` contributor bound, plus what it adds and within what it narrows to.
     */
    permissions?: PermissionsEnum[];
    /**
     * What contributors made of `permissions`, for the checks that ask the role itself. Set by
     * `RoleAuthorizationService`, and only when a contributor added a permission or narrowed them.
     */
    permissionContribution?: IPermissionContribution;
    /**
     * What the `AUTHORIZATION_STATE_CONTRIBUTORS` contributors pinned about the caller beside the permissions, such as
     * their user type. Set by `RoleAuthorizationService`, and only when a contributor answered a flag.
     */
    authorizationFlags?: Record<string, unknown>;
    /**
     * Set by `JwtStrategy` only when the request is authenticated by a third-party OAuth-app token (and
     * `OAUTH_APP_TOKEN_SCOPE_ENFORCEMENT` is not `false`): the client the user approved and the scopes they
     * approved. Its presence is what makes role checks refuse and permission checks narrow
     * (`RequestContext.currentOAuthAppScopes()`, `auth/oauth-app-scope.ts`).
     */
    oauthApp?: IOAuthAppTokenGrant;
    /**
     * Set by `JwtStrategy` only when the request is authenticated by a token of the embed exchange: the credential it
     * was minted for. Its presence holds the request's permissions to `EMBED_TOKEN_PERMISSIONS`, in `permissions` and
     * in the permission guards (`embed/embed-session.ts`).
     */
    embedCredentialId?: ID;
    /**
     * Set by `JwtRefreshTokenStrategy` only (`POST /auth/refresh-token`): the organization the refresh token was minted
     * for, read from that token once it is verified (its signature and its stored, unrevoked record), or null when it
     * names none. The refresh keeps the new tokens in it while the user is still an active member of it, so a switch
     * made in another client does not move this one (`AuthService.rotateTokens`).
     */
    refreshTokenOrganizationId?: ID | null;
}
