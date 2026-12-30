import { ID } from './base-entity.model';

/**
 * The port a bulk invitation reads an access profile's role through (`POST /invite/emails` with `accessProfileId`).
 *
 * Bound by the package that owns access profiles. While nothing is bound, a request that names a profile is refused
 * and every other request is answered as it always was. The role read is then checked as a role named in the request
 * is: an inviter grants only their own level or lower.
 */
export const INVITE_ACCESS_PROFILES = 'INVITE_ACCESS_PROFILES';

/** Answers the role of an access profile, bound under {@link INVITE_ACCESS_PROFILES}. */
export interface IInviteAccessProfileSource {
	/**
	 * @param accessProfileId An access profile of the caller's tenant.
	 * @returns The id of the profile's role, or null when the profile does not exist, names no role, or is not the
	 * caller's to grant.
	 */
	roleIdOf(accessProfileId: ID): Promise<ID | null>;
}
