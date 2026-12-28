import { FactoryProvider, Type } from '@nestjs/common';
import {
	IAuthorizationStateBase,
	IAuthorizationStateContext,
	IAuthorizationStateContribution,
	IAuthorizationStateContributor,
	IUser
} from '@gauzy/contracts';
import { IPermissionContribution } from '../core/context/types';
import { boundImplementations, MultiPortBinding, provideMultiPort } from '../core/multi-port';

/**
 * What adds to, or narrows, the permissions a user's role grants.
 *
 * A package that grants permissions beside the role (a bundle, an elevation) or holds a caller to fewer of them (the
 * scopes of a credential, the ceiling of a user type) binds its contributor to this token: one, or a list where several
 * packages bring their own. `RoleAuthorizationService.attachAuthorizationState` asks them each time it pins a user's
 * state, after it pinned the role's. With nothing bound, a user holds exactly what their role grants.
 *
 * A contributor is built before `RoleAuthorizationService`, so it cannot inject that service or one that needs it.
 */
export const AUTHORIZATION_STATE_CONTRIBUTORS = Symbol('AUTHORIZATION_STATE_CONTRIBUTORS');

/** What is bound to {@link AUTHORIZATION_STATE_CONTRIBUTORS}: one contributor, or a list of them. */
export type AuthorizationStateContributors = MultiPortBinding<IAuthorizationStateContributor>;

/**
 * The flag under which a contributor pins the caller's user type (a `UserTypeEnum` value). The viewer the access
 * checks are asked about carries it (`currentAccessViewer`); without it, a caller is an internal user.
 */
export const USER_TYPE_FLAG = 'userType';

/** What a user holds once every contribution is applied. */
export interface IContributedAuthorizationState {
	readonly permissions: string[];
	/** The part of it the contributors made; absent when they added nothing and narrowed nothing. */
	readonly contribution?: IPermissionContribution;
	/** The flags of every contributor; absent when none set one. */
	readonly flags?: Record<string, unknown>;
}

/** Binds the contributors of several packages to {@link AUTHORIZATION_STATE_CONTRIBUTORS} at once. */
export function provideAuthorizationStateContributors(
	contributors: Type<IAuthorizationStateContributor>[]
): FactoryProvider<IAuthorizationStateContributor[]> {
	return provideMultiPort(AUTHORIZATION_STATE_CONTRIBUTORS, contributors, boundImplementations);
}

/**
 * Narrows permissions to a ceiling.
 *
 * @param permissions The permissions.
 * @param ceiling The only permissions allowed; `null` for no ceiling.
 * @returns Those the ceiling allows.
 */
export function withinCeiling<T extends string>(permissions: readonly T[], ceiling: readonly string[] | null): T[] {
	return permissions.filter((permission) => ceiling === null || ceiling.includes(permission));
}

/**
 * Answers "does this user hold any one of these permissions?" as far as the contributions to them decide it, for a
 * check that asks the stored rows of the role: those know nothing of a contribution.
 *
 * @param permissions The permissions, any one of which suffices.
 * @param contribution What the contributors made of the user's permissions.
 * @returns `true` when a contributor added one of them, `false` when the ceiling leaves none of them, otherwise the
 * permissions the role decides about.
 */
export function contributedVerdict<T extends string>(
	permissions: readonly T[],
	{ added, ceiling }: IPermissionContribution
): boolean | T[] {
	const reachable = withinCeiling(permissions, ceiling);
	if (reachable.length === 0) {
		return false;
	}
	return reachable.some((permission) => added.includes(permission)) || reachable;
}

/**
 * Asks every contributor about a user and applies what they answer to the role's permissions.
 *
 * Every contributor is given the role's own state, not what another one made of it, and every addition is applied
 * before any restriction. So the answer does not depend on the order of the contributors, and a ceiling holds for
 * what a bundle adds. Only a flag two contributors both set depends on it: the later one's is kept.
 *
 * @param contributors The contributors.
 * @param user The user, with the role's permissions pinned.
 * @param base The role's own state.
 * @param context The tenant, and the credential the request came with.
 * @returns What the user holds.
 */
export async function contributedAuthorizationState(
	contributors: readonly IAuthorizationStateContributor[],
	user: IUser,
	base: IAuthorizationStateBase,
	context: IAuthorizationStateContext
): Promise<IContributedAuthorizationState> {
	const contributions: IAuthorizationStateContribution[] = [];
	for (const contributor of contributors) {
		contributions.push(await contributor.contribute(user, base, context));
	}

	const ceiling = ceilingOf(contributions);
	const permissions = withinCeiling(withAdditions(base.permissions, contributions), ceiling);
	const added = permissions.filter((permission) => !base.permissions.includes(permission));
	const flags = flagsOf(contributions);

	return {
		permissions,
		...((ceiling || added.length > 0) && { contribution: { added, ceiling } }),
		...(Object.keys(flags).length > 0 && { flags })
	};
}

/** The role's permissions and every key a contributor adds, each once. */
function withAdditions(
	granted: readonly string[],
	contributions: readonly IAuthorizationStateContribution[]
): string[] {
	const added = contributions.flatMap((contribution) => contribution.add ?? []);
	return [...new Set([...granted, ...added])];
}

/** What every contributor that narrows allows; `null` when none narrows. An empty list allows nothing. */
function ceilingOf(contributions: readonly IAuthorizationStateContribution[]): readonly string[] | null {
	return contributions
		.map((contribution) => contribution.restrictTo)
		.filter((restrictTo) => restrictTo !== undefined)
		.reduce((ceiling, restrictTo) => withinCeiling(restrictTo, ceiling), null);
}

function flagsOf(contributions: readonly IAuthorizationStateContribution[]): Record<string, unknown> {
	return Object.assign({}, ...contributions.map((contribution) => contribution.flags ?? {}));
}
