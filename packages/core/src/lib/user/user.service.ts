// Modified code from https://github.com/xmlking/ngx-starter-kit.
// MIT License, see https://github.com/xmlking/ngx-starter-kit/blob/develop/LICENSE
// Copyright (c) 2018 Sumanth Chinthagunta

import {
	BadRequestException,
	ForbiddenException,
	Injectable,
	Logger,
	NotFoundException,
	Optional,
	UnauthorizedException
} from '@nestjs/common';
import {
	InsertResult,
	SelectQueryBuilder,
	Brackets,
	WhereExpressionBuilder,
	FindOptionsWhere,
	In,
	UpdateResult,
	DeleteResult,
	MoreThan,
	MoreThanOrEqual,
	IsNull,
	SaveOptions
} from 'typeorm';
import { EventBus } from '@nestjs/cqrs';
import { JwtPayload } from 'jsonwebtoken';
import * as moment from 'moment';
import {
	ComponentLayoutStyleEnum,
	CurrentPasswordErrorCode,
	IAccountChangeProof,
	EmployeeKindEnum,
	ID,
	IEmployee,
	IFindMeUser,
	IUser,
	IUserUiPreferences,
	IUserUiPreferencesUpdateInput,
	isEEAOrUKRegion,
	LanguagesEnum,
	PermissionsEnum,
	RolesEnum,
	UserStats
} from '@gauzy/contracts';
import { isBetterSqlite3, isSqlite } from '@gauzy/config';
import { isNotEmpty } from '@gauzy/utils';
import { prepareSQLQuery as p } from './../database/database.helper';
import { TenantAwareCrudService } from './../core/crud';
import { IFindOneOptions } from './../core/crud/icrud.service';
import { RequestContext } from './../core/context';
import { runOutsideOrganizationBoundary } from './../core/crud/organization-boundary';
import { freshTimestamp, getUserDummyImage, MultiORMEnum, parseFindOptionsRelations } from './../core/utils';
import { EmployeeService } from '../employee/employee.service';
import { liftEmployeeAgentRestrictions } from '../employee/agent-exit-logout-restriction';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { TaskService } from '../tasks/task.service';
import { MikroOrmUserRepository } from './repository/mikro-orm-user.repository';
import { TypeOrmUserRepository } from './repository/type-orm-user.repository';
import { User } from './user.entity';
import { Employee } from '../core/entities/internal';
import { validateUserDeletion } from './default-protected-users';
import { assertUiPreferencesSize, mergeUiPreferences, sanitizeUiPreferencesPatch } from './ui-preferences.util';
import { isEmailAddressChange, UNCONFIRMED_EMAIL_STATE } from './email-change.util';
import { assertNotAnotherSuperAdmin, isCallerKeptFromSuperAdmins } from './super-admin-access';
import { isAvatarRemoval } from './user-avatar';
import { isPlaceholderImageUrl } from '../placeholder-image/placeholder-image-url';
import { UserEmailChangedEvent } from './events/user-email-changed.event';
import { PasswordHashService } from '../password-hash/password-hash.service';
import {
	assertRoleAssignmentAllowed,
	extractRoleIds,
	IRoleAssignmentPayload,
	normalizeRolePayload
} from './role-assignment.helper';
import {
	emailVerificationClaimWhere,
	emailVerificationClaimWhereMikroOrm,
	magicCodeClaimWhere
} from '../shared/single-use/claim-criteria';
import { assertFirstPartyRequest } from '../auth/oauth-app-first-party';
import { LoginAttemptScope, LoginAttemptService } from '../auth/login-attempt.service';
import { awaitingOwnerToken, holdsProvenAddress } from '../auth/proven-address';
import { accountsOfAddress } from '../auth/same-address';
import { CurrentPasswordException, accountChangeRequiresPassword, isAccountChangeChecked } from './current-password';
import {
	detachEmployeeReferences,
	detachUserReferences,
	employeeIdsOfUser,
	lockRowForUpdate,
	lockRowsForUpdate
} from './user-authorship';

/**
 * The account-status predicate every authentication path applies.
 *
 * `login()` and `getJwtAccessToken()` filter on it at issuance and, since GHSA-3cgp-wmrg-4fqg,
 * `JwtStrategy.validate()` re-applies it on every request. `checkIfExists` / `checkIfExistsThirdParty`
 * back `GET /auth/authenticated`, which is the call the web and desktop clients use to decide whether a
 * session is still good — without the predicate that endpoint kept answering `true` for a deactivated or
 * archived account while every other endpoint answered 401.
 */
const ACTIVE_ACCOUNT = { isActive: true, isArchived: false } as const;

/**
 * How many rows {@link UserService.findAccountsUsingPasswords} reads and verifies PER CANDIDATE
 * ADDRESS. That check runs on the boot path, `user.email` carries a plain (non-unique) index, and a
 * password verification costs tens to hundreds of milliseconds by design — so the work has to be
 * capped rather than scale with the number of tenants that happen to hold the same seeded address
 * (GHSA-4r2r-mv32-3468).
 *
 * The budget is per address rather than global: one shared `IN (...)` limit let the rows of whichever
 * address the database returned first use up the whole allowance, so a rotated `admin@ever.co` in ten
 * tenants could hide an `employee@ever.co` that still had its published password.
 */
const MAX_ROWS_PER_ACCOUNT = 5;

@Injectable()
export class UserService extends TenantAwareCrudService<User> {
	constructor(
		readonly typeOrmUserRepository: TypeOrmUserRepository,
		readonly mikroOrmUserRepository: MikroOrmUserRepository,
		private readonly _employeeService: EmployeeService,
		private readonly _taskService: TaskService,
		private readonly _passwordHashService: PasswordHashService,
		// Optional: seeders and other contexts load UserModule without the global activity log module.
		@Optional() private readonly _activityLogService?: ActivityLogService,
		@Optional() private readonly _eventBus?: EventBus,
		@Optional() private readonly _loginAttemptService?: LoginAttemptService
	) {
		super(typeOrmUserRepository, mikroOrmUserRepository);
	}

	/**
	 * Returns the total number of users without any filters/options.
	 * Uses the underlying ORM repositories directly.
	 */
	public async countAll(): Promise<number> {
		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				return await this.mikroOrmUserRepository.count();
			case MultiORMEnum.TypeORM:
			default:
				return await this.typeOrmUserRepository.count();
		}
	}

	/**
	 * Get the count of users and the number of users who logged in during the last 30 days.
	 *
	 * @returns {Promise<UserStats>} - A promise that resolves to an object containing user statistics.
	 */
	async getUserStats(): Promise<UserStats> {
		try {
			const [count, agentUsers, lastMonthActiveUsers] = await Promise.all([
				this.count(), // Get the total number of users
				this.countAgentUsers(), // The users behind agent employees, which are not people
				this.getMonthlyActiveUsers() // Get the number of users active in the last 30 days
			]);

			return {
				count: Math.max(0, count - agentUsers), // The total number of users (people)
				lastMonthActiveUsers // The number of active users in the last month (an agent never signs in)
			};
		} catch (error) {
			console.error('Error fetching user stats:', error);
			throw new Error(`Failed to retrieve user statistics: ${error.message}`);
		}
	}

	/**
	 * The users that stand behind an agent employee (`employee.kind = 'agent'`): the accounts the
	 * agent-provisioning path creates, which have no password and never sign in. Left out of the user
	 * statistics, which count people.
	 *
	 * Scoped like the user count it is subtracted from: the caller's tenant when there is one, and the whole
	 * instance when there is none (the public `GET /stats/global`). An account behind an agent employee stays
	 * an agent account after that employee is retired (soft-deleted), so retired employee rows count here; a
	 * soft-deleted USER is in neither count.
	 *
	 * @returns {Promise<number>} - The number of agent users
	 */
	async countAgentUsers(): Promise<number> {
		const tenantId = RequestContext.currentTenantId();
		// `withDeleted` keeps the retired agent employees in the join; it also lifts the soft-delete filter of
		// the users, which is therefore stated explicitly.
		const query = this.typeOrmRepository
			.createQueryBuilder('user')
			.withDeleted()
			.innerJoin(Employee, 'employee', 'employee.userId = user.id AND employee.kind = :agentKind', {
				agentKind: EmployeeKindEnum.AGENT
			})
			.where('user.deletedAt IS NULL');
		if (tenantId) {
			query.andWhere('user.tenantId = :tenantId', { tenantId });
		}
		const row = await query
			.select('COUNT(DISTINCT user.id)', 'agentUsers')
			.getRawOne<{ agentUsers: string | number }>();
		return Number(row?.agentUsers ?? 0) || 0;
	}

	/**
	 * Get the count of users who logged in during the last 30 days.
	 *
	 * @returns {Promise<number>} - The count of active users
	 */
	async getMonthlyActiveUsers(): Promise<number> {
		try {
			// Calculate the date 30 days ago
			const lastLoginAt = moment().subtract(30, 'days').toDate();

			// Use the count method to fetch the count of users with lastLoginAt within the last 30 days
			return await super.count({
				where: { lastLoginAt: MoreThan(lastLoginAt) }
			});
		} catch (error) {
			// Handle error, log it, or throw a custom exception
			console.error('Error fetching monthly active users:', error);
			throw new Error('Unable to retrieve monthly active users count.');
		}
	}

	/**
	 * Fetches the logged-in user's details along with associated employee details if requested.
	 *
	 * @param options Options for the findMeUser method.
	 * @returns A promise resolving to the user details.
	 */
	public async findMeUser(options: IFindMeUser): Promise<IUser> {
		let employee: IEmployee;

		// Check if there are relations to include and remove 'employee' from them if present.
		if (options.relations && options.relations.length > 0) {
			const index = options.relations.indexOf('employee');
			if (index > -1) {
				options.relations.splice(index, 1); // Removing 'employee' to handle it separately
			}
		}

		// Fetch the user along with requested relations (excluding employee).
		const user = await this.findMe(options.relations);

		// Fetch employee details if 'includeEmployee' is true
		if (options.includeEmployee) {
			const relations = options.includeOrganization ? { organization: true } : [];
			employee = await this._employeeService.findOneByUserId(user.id, undefined, {
				relations: parseFindOptionsRelations(relations)
			});
		}

		// Return user data combined with employee data, if it exists.
		return new User({
			...user,
			...(employee && { employee }) // Conditionally add employee info to the response
		});
	}

	/**
	 * Retrieves details of the currently logged-in user, including specified relations.
	 *
	 * @param relations An array of strings indicating which relations of the user to include.
	 * @returns A Promise resolving to the IUser object with the desired relations.
	 */
	private async findMe(relations: string[] = []): Promise<IUser> {
		try {
			// Get the current user's ID from the RequestContext
			const userId = RequestContext.currentUserId();
			// Fetch and return the user's details based on the provided relations
			return await this.findOneByIdString(userId, { relations });
		} catch (error) {
			// Log the error for debugging purposes
			console.error('Error in findMe:', error);
		}
	}

	/**
	 * Marked email as verified for user
	 *
	 * @param id
	 * @param email The address the confirmation was issued for. When given, the write only applies
	 * while the account still holds that address, so a confirmation that completes just after the user
	 * moved to another address is not recorded for the new one.
	 * @returns whether the confirmation was recorded (false: the account no longer holds `email`).
	 */
	public async markEmailAsVerified(id: ID, email?: string): Promise<boolean> {
		const where = email === undefined ? { id } : { id, email };

		// A self-registration waits inactive for exactly this confirmation (owner decision 4, see
		// `AuthService.register`): the confirmed address activates it. Only that state matches: inactive, no
		// tenant yet and never confirmed. An account an admin deactivated belongs to a tenant, so confirming
		// an address never re-activates it. Done before the confirmation is recorded, so a failure here
		// leaves the link usable for another try instead of a confirmed account that can never sign in.
		await this.activatePendingSignup(where);

		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				return (
					(await this.mikroOrmRepository.nativeUpdate(where, {
						emailVerifiedAt: freshTimestamp(),
						emailToken: null,
						code: null,
						codeExpireAt: null
					})) > 0
				);
			case MultiORMEnum.TypeORM: {
				const { affected } = await this.typeOrmRepository.update(where, {
					emailVerifiedAt: freshTimestamp(),
					emailToken: null,
					code: null,
					codeExpireAt: null
				});
				// Same reading as storeEmailVerificationCode: only a reported 0 means nothing was written.
				return affected !== 0;
			}
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
	}

	/**
	 * Activates a self-registration that is waiting for its e-mail confirmation: an account that is
	 * inactive, has no tenant yet and has never confirmed its address. Any other account is left as it is.
	 *
	 * @param where The account (`id`, and the confirmed `email` when known).
	 * @returns Whether an account was activated.
	 */
	private async activatePendingSignup(where: { id: ID; email?: string }): Promise<boolean> {
		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				return (
					(await this.mikroOrmRepository.nativeUpdate(
						{ ...where, isActive: false, tenantId: null, emailVerifiedAt: null } as any,
						{ isActive: true }
					)) > 0
				);
			case MultiORMEnum.TypeORM: {
				const { affected } = await this.typeOrmRepository.update(
					{ ...where, isActive: false, tenantId: IsNull(), emailVerifiedAt: IsNull() },
					{ isActive: true }
				);
				return !!affected;
			}
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
	}

	/**
	 * GET a user by email across EVERY tenant of the installation.
	 *
	 * 🛑 This lookup is deliberately GLOBAL and must only be used by the pre-authentication flows
	 * that have no tenant context yet — social/OAuth login and social signup, where the address is
	 * what identifies the account in the first place. Calling it from a request handler that already
	 * knows the caller's tenant turns it into a cross-tenant disclosure (and an account-existence
	 * oracle) for the whole deployment: it answers for a user of any tenant.
	 *
	 * Tenant-scoped callers must use {@link getUserByEmailInTenant} instead.
	 *
	 * @param email
	 * @returns the user with that email in ANY tenant, or null
	 */
	async getUserByEmail(email: string): Promise<IUser | null> {
		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				return await this.mikroOrmRepository.findOne({ email } as any);
			case MultiORMEnum.TypeORM:
				return await this.typeOrmRepository.findOneBy({ email });
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
	}

	/**
	 * GET a user by email INSIDE a single tenant.
	 *
	 * The tenant-safe counterpart of {@link getUserByEmail}: anything reachable from an
	 * authenticated request handler must go through here so that one tenant can never read — or
	 * probe for the existence of — an account belonging to another.
	 *
	 * Fails closed on a missing tenant: an `undefined` key is DROPPED from a TypeORM `where` object
	 * in this codebase (see TYPEORM_NULL_WHERE_ISOLATION), so passing an absent `tenantId` straight
	 * through would silently widen the query back to the global lookup this method exists to
	 * replace. "I could not work out which tenant to search" must answer "no user", never "here is
	 * somebody else's".
	 *
	 * @param email
	 * @param tenantId the tenant the lookup is restricted to
	 * @returns the user with that email in that tenant, or null
	 */
	async getUserByEmailInTenant(email: string, tenantId: ID): Promise<IUser | null> {
		if (!email || !tenantId) {
			return null;
		}
		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				return await this.mikroOrmRepository.findOne({ email, tenantId } as any);
			case MultiORMEnum.TypeORM:
				return await this.typeOrmRepository.findOneBy({ email, tenantId });
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
	}

	/**
	 * The account a sign-in through an identity provider (Google, GitHub, Keycloak…) resolves a verified email to.
	 *
	 * A row nobody has proven is never chosen: one with no tenant and no verified email is a self-registration that
	 * never got past `POST /auth/register`, which takes any address without proof of owning it. Matching it handed
	 * the session of the address's real owner, on their first sign-in through the provider, to whoever had
	 * registered the address first with a password of their own, and with it the workspace the owner then created.
	 * When several rows carry the email, a verified one is chosen before an unverified one.
	 *
	 * Only active, non-archived rows are considered: `getJwtAccessToken` refuses any other, so preferring a verified
	 * but deactivated row over an active one would turn the sign-in into an error instead of signing in the account
	 * that is still allowed in.
	 *
	 * @param email The email the identity provider vouches for.
	 * @returns The account, or null when no proven, active account carries the email.
	 * @deprecated The provider sign-in uses {@link findOAuthLoginUsers} (owner decision 5): it matches only accounts
	 * whose own address is confirmed, and offers the workspace picker when there are several.
	 */
	async findOAuthLoginUser(email: string): Promise<IUser | null> {
		const rows: IUser[] =
			this.ormType === MultiORMEnum.MikroORM
				? ((await this.mikroOrmRepository.find({ email, ...ACTIVE_ACCOUNT } as any)) as IUser[])
				: await this.typeOrmRepository.find({ where: { email, ...ACTIVE_ACCOUNT } });
		const accounts = accountsOfAddress(rows, email);
		const proven = accounts.filter((row) => !!row.tenantId || !!row.emailVerifiedAt);

		return proven.find((row) => !!row.emailVerifiedAt) ?? proven[0] ?? null;
	}

	/**
	 * The accounts a sign-in through an identity provider (Google, GitHub, Keycloak…) may resolve a provider-verified
	 * email to: the active accounts with that address that have confirmed it themselves (owner decision 5).
	 *
	 * An unconfirmed account carrying the address may have been registered by anyone, since `POST /auth/register`
	 * takes any address without proof, or set by an admin of another tenant. Matching it signed the address's owner
	 * in to a workspace whose password someone else holds. Every match is returned: when there are several, the
	 * caller offers the workspace picker rather than choosing one.
	 *
	 * @param email The email the identity provider vouches for, as the provider wrote it.
	 * @param options.requireVerifiedAccount `false` (the `SOCIAL_SIGNIN_REQUIRE_VERIFIED_ACCOUNT=false` switch) also
	 * accepts an unconfirmed account that belongs to a tenant, as {@link findOAuthLoginUser} did.
	 * @returns The matching accounts; empty when none.
	 */
	async findOAuthLoginUsers(email: string, { requireVerifiedAccount = true } = {}): Promise<IUser[]> {
		// An absent email would be dropped from the `where` and match every user.
		if (!email) {
			return [];
		}
		const where = { email, isActive: true, isArchived: false };
		const rows: IUser[] =
			this.ormType === MultiORMEnum.MikroORM
				? ((await this.mikroOrmRepository.find(where as any)) as IUser[])
				: await this.typeOrmRepository.find({ where });

		return accountsOfAddress(rows, email).filter((row) =>
			requireVerifiedAccount ? !!row.emailVerifiedAt : !!row.emailVerifiedAt || !!row.tenantId
		);
	}

	/**
	 * Checks if a user with the given email exists.
	 * @param {string} email - The email of the user to check.
	 * @returns {Promise<boolean>} - A promise that resolves to true if the user exists, otherwise false.
	 */
	async checkIfExistsEmail(email: string): Promise<boolean> {
		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				return !!(await this.mikroOrmRepository.findOne({ email } as any));
			case MultiORMEnum.TypeORM:
				return !!(await this.typeOrmRepository.findOneBy({ email }));
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
	}

	/**
	 * Checks if a user with the given ID exists.
	 * @param {string} id - The ID of the user to check.
	 * @returns {Promise<boolean>} - A promise that resolves to true if the user exists, otherwise false.
	 */
	async checkIfExists(id: string): Promise<boolean> {
		// An empty id must never reach the repository: `findOneBy({ id: undefined })` drops the predicate
		// and returns the FIRST user row (see getIfExists) — for the JWT strategy that meant any token
		// signed with JWT_SECRET but carrying no `id` claim authenticated as that user.
		if (!id) {
			return false;
		}
		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				return !!(await this.mikroOrmRepository.findOne({ id, ...ACTIVE_ACCOUNT } as any));
			case MultiORMEnum.TypeORM:
				return !!(await this.typeOrmRepository.findOneBy({ id, ...ACTIVE_ACCOUNT }));
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
	}

	/**
	 * Checks if a user with the given third party ID exists.
	 * @param {string} thirdPartyId - The third party ID of the user to check.
	 * @returns {Promise<boolean>} - A promise that resolves to true if the user exists, otherwise false.
	 */
	async checkIfExistsThirdParty(thirdPartyId: string): Promise<boolean> {
		if (!thirdPartyId) {
			return false;
		}
		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				return !!(await this.mikroOrmRepository.findOne({ thirdPartyId, ...ACTIVE_ACCOUNT } as any));
			case MultiORMEnum.TypeORM:
				return !!(await this.typeOrmRepository.findOneBy({ thirdPartyId, ...ACTIVE_ACCOUNT }));
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
	}

	/**
	 * Retrieves a user with the given ID if it exists.
	 *
	 * The id MUST be present. TypeORM silently omits an `undefined` (and, before
	 * TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR, a `null`) where value, so `findOneBy({ id: undefined })`
	 * became `SELECT ... LIMIT 1` and returned an arbitrary user — the JWT strategy authenticated any
	 * JWT_SECRET-signed token that had no `id` claim (invite / estimate / team-join / appointment /
	 * magic-code tokens) as the first user in the table.
	 *
	 * @param {string} id - The ID of the user to retrieve.
	 * @returns {Promise<User | undefined>} - A promise that resolves to the user if it exists, otherwise undefined.
	 */
	async getIfExists(id: string): Promise<User | undefined> {
		if (!id) {
			return undefined;
		}
		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				return await this.mikroOrmUserRepository.findOne({ id });

			case MultiORMEnum.TypeORM: {
				// `find`, not `findOneBy`: the JWT strategy calls this on EVERY authenticated request. `findOneBy`
				// adds `take: 1`, and TypeORM answers a limited query that has joins (the user's eager `image`) with
				// two round trips — a `SELECT DISTINCT` of the ids, then the rows. A primary-key lookup can match one
				// row at most, so the unlimited `find` returns the same user (with the same eager relations and the
				// same soft-delete filter) in one round trip.
				const [user] = await this.typeOrmRepository.find({ where: { id } });
				return user ?? null;
			}
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
	}

	/**
	 * Retrieves a user with the given third party ID if it exists.
	 * @param {string} thirdPartyId - The third party ID of the user to retrieve.
	 * @returns {Promise<User | undefined>} - A promise that resolves to the user if it exists, otherwise undefined.
	 */
	async getIfExistsThirdParty(thirdPartyId: string): Promise<User | undefined> {
		if (!thirdPartyId) {
			return undefined;
		}
		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				return await this.mikroOrmUserRepository.findOne({ thirdPartyId });

			case MultiORMEnum.TypeORM:
				return await this.typeOrmRepository.findOneBy({ thirdPartyId });
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
	}

	/**
	 * Creates a new user.
	 * @param {User} user - The user object to create.
	 * @returns {Promise<InsertResult>} - A promise that resolves to the insert result.
	 */
	async createOne(user: User): Promise<InsertResult> {
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const entity = this.mikroOrmRepository.create(user as any, { partial: true, managed: true });
				await this.mikroOrmRepository.persistAndFlush(entity);
				const result = new InsertResult();
				result.identifiers = [{ id: entity.id }];
				result.generatedMaps = [{ id: entity.id }];
				result.raw = entity;
				return result;
			}
			case MultiORMEnum.TypeORM:
				return await this.typeOrmRepository.insert(user);
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
	}

	/**
	 * Updates the password for a user.
	 *
	 * @param id - The ID of the user whose password is to be changed.
	 * @param hash - The new hashed password to set for the user.
	 * @param options.endSessions - Also clear the refresh-token hash kept on the user row, in the same write (a
	 * password reset, which also signs out every session through `UserSessionService.signOutAllSessionsOf`). Left off
	 * when the same password is only rehashed at sign-in.
	 * @returns A promise resolving to the updated user entity.
	 * @throws ForbiddenException if the operation fails.
	 */
	async changePassword(
		id: ID,
		hash: string,
		{ endSessions = false }: { endSessions?: boolean } = {}
	): Promise<UpdateResult | User> {
		try {
			// Update the password hash for the user (and clear the refresh-token hash kept on the row when asked)
			return await this.update(id as string, endSessions ? { hash, refreshToken: null } : { hash });
		} catch (error) {
			// Throw a ForbiddenException if any error occurs
			throw new ForbiddenException('Failed to update the password.');
		}
	}

	/**
	 * Checks that a person who changes the password or the address of their own account is its owner: an open session
	 * alone (a computer left unlocked, a copied token) does not say it is them. They state their current password, or the
	 * sign-in code e-mailed to their current address, which is spent here. A wrong one counts with the failed sign-ins of
	 * the address, so this is not a second place to guess it.
	 *
	 * @param user - The caller's own account, as stored.
	 * @param currentPassword - The password they stated, if any.
	 * @param currentEmailCode - The e-mailed code they stated, if any. Read only when no password can be checked.
	 * @throws CurrentPasswordException when it is wrong, or missing where the deployment asks for it.
	 */
	async assertCurrentPassword(
		user: IUser,
		currentPassword: string | null | undefined,
		currentEmailCode?: string | null
	): Promise<void> {
		// An account opened with a provider or an e-mailed code has no password to state
		const hasPassword = !!user.hash;
		if (hasPassword && currentPassword) {
			await this.checkCurrentPassword(user, currentPassword);
			return;
		}
		if (currentEmailCode) {
			await this.checkCurrentEmailCode(user, currentEmailCode);
			return;
		}
		if (!accountChangeRequiresPassword()) {
			return;
		}
		if (hasPassword) {
			throw new CurrentPasswordException(CurrentPasswordErrorCode.REQUIRED);
		}
		throw new CurrentPasswordException(CurrentPasswordErrorCode.EMAIL_CODE_REQUIRED);
	}

	private async checkCurrentPassword(user: IUser, currentPassword: string): Promise<void> {
		const attempt = await this._loginAttemptService?.begin(LoginAttemptScope.PASSWORD, user.email);
		let isRight: boolean;
		try {
			isRight = await this._passwordHashService.verify(currentPassword, user.hash);
		} catch (error) {
			await attempt?.release();
			throw error;
		}
		if (!isRight) {
			await attempt?.fail();
			throw new CurrentPasswordException(CurrentPasswordErrorCode.INVALID);
		}
		await attempt?.succeed();
	}

	/**
	 * Checks a sign-in code e-mailed to the address the account has now, and spends it.
	 */
	private async checkCurrentEmailCode(user: IUser, currentEmailCode: string): Promise<void> {
		const attempt = await this._loginAttemptService?.begin(LoginAttemptScope.MAGIC_CODE, user.email);
		let isClaimed: boolean;
		try {
			isClaimed = await this.claimSignInCode(user.id, user.email, currentEmailCode);
		} catch (error) {
			await attempt?.release();
			throw error;
		}
		if (!isClaimed) {
			await attempt?.fail();
			throw new CurrentPasswordException(CurrentPasswordErrorCode.EMAIL_CODE_INVALID);
		}
		await attempt?.succeed();
	}

	/**
	 * Applies {@link assertCurrentPassword} to a profile update that changes the caller's own password or address.
	 */
	private async assertCurrentPasswordFor(id: ID | number, entity: User, proof: IAccountChangeProof): Promise<void> {
		const isOwnAccount = String(RequestContext.currentUserId()) === String(id);
		if (!isOwnAccount || !isAccountChangeChecked(proof)) {
			return;
		}

		const user = await this.findOneByIdString(id as ID);
		const changesPassword = entity['hash'] !== undefined;
		if (changesPassword || isEmailAddressChange(user.email, entity.email)) {
			await this.assertCurrentPassword(user, proof.currentPassword, proof.currentEmailCode);
		}
	}

	/**
	 * Updates the profile of a user.
	 * Ensures the user has the necessary permissions and applies restrictions to role updates.
	 *
	 * @param id - The ID of the user to update.
	 * @param entity - The user entity with updated data.
	 * @param currentPassword - The caller's current password, for a change of their own password or address.
	 * @param currentEmailCode - The sign-in code e-mailed to their current address, which confirms it as well.
	 * @returns The updated user entity.
	 * @throws ForbiddenException if the user lacks the required permissions or attempts unauthorized updates.
	 */
	async updateProfile(
		id: ID | number,
		entity: User,
		currentPassword?: string,
		currentEmailCode?: string
	): Promise<IUser> {
		// The path id is authoritative. Every check below authorizes THIS id, and save() persists the
		// entity's id — a body `id` (the update DTO is not whitelisted) must never re-point the write to
		// another user (e.g. overwrite the SUPER_ADMIN's password hash from a PROFILE_EDIT account).
		entity.id = id as ID;

		// Retrieve the current user's role ID from the RequestContext
		const currentRoleId = RequestContext.currentRoleId();
		const currentUserId = RequestContext.currentUserId();

		// Ensure the user has the appropriate permissions
		if (
			RequestContext.hasPermission(PermissionsEnum.PROFILE_EDIT) &&
			!RequestContext.hasPermission(PermissionsEnum.ORG_USERS_EDIT)
		) {
			// Users can only edit their own profile
			if (currentUserId !== id) {
				throw new ForbiddenException();
			}
		}

		// Read the role the body assigns in EVERY form it can take — `roleId`, `role` as a bare id string,
		// `role: { id }` — and make the payload persist exactly that id (GHSA-x4mv-fhwj-g3rp). A string
		// `role` used to be invisible to the checks below while TypeORM still wrote it as the FK, and a
		// `null` role cleared the caller's own role. A malformed role key or a `role`/`roleId` pair that
		// disagrees is a 400; this runs before the `try`, which turns every error into a 403.
		normalizeRolePayload(entity);

		// Also before the `try`: the client reads from the 400 which password to ask for
		await this.assertCurrentPasswordFor(id, entity, { currentPassword, currentEmailCode });

		let user: IUser;

		try {
			// Fetch the user by ID if the ID is a string
			if (typeof id == 'string') {
				user = await this.findOneByIdString(id, { relations: { role: true } });
			}

			// Restrict updates to Super Admin role without appropriate permission
			if (user.role.name === RolesEnum.SUPER_ADMIN) {
				if (!RequestContext.hasPermission(PermissionsEnum.SUPER_ADMIN_EDIT)) {
					throw new ForbiddenException();
				}
			}

			// Restrict updates to Super Admin role without appropriate permission
			if (user.role.name === RolesEnum.SUPER_ADMIN) {
				if (!RequestContext.hasPermission(PermissionsEnum.SUPER_ADMIN_EDIT)) {
					throw new ForbiddenException();
				}
			}

			// Restrict users from updating their own role.
			// Every role identifier the (normalized) payload carries is checked — `roleId`, `role` as an
			// id string and `role: { id }` alike — otherwise a user could escalate their own privileges
			// (e.g. to SUPER_ADMIN) through whichever form the check forgot. Reject if any of them differs
			// from the caller's current role.
			// Compare as strings: `id` is typed `ID | number`, so a numeric-equivalent value must not
			// slip past the self-update check on a strict `===`.
			if (String(currentUserId) === String(id)) {
				const requestedRoleIds = extractRoleIds(entity);
				if (requestedRoleIds.some((roleId) => String(roleId) !== String(currentRoleId))) {
					throw new ForbiddenException();
				}
			} else {
				// Updating SOMEONE ELSE: granting SUPER_ADMIN is reserved to callers who may edit super
				// admins (the same boundary the register handler and invite creation enforce). The role is
				// resolved from the database — never from a client-supplied role name.
				await this.assertCanAssignRoles(entity);
			}

			// The organization a profile points at must be one the user belongs to. `lastOrganizationId` is
			// what a token without an organization claim falls back to and what the next sign-in scopes its
			// token to, so naming another organization of the tenant here put the user inside it.
			await this.assertOrganizationPreferencesAreMemberships(user, entity);

			// A password or an address is how an account is kept for good, so a session that came from an API token does
			// not set one: it would hold the account after the API token is revoked.
			if (entity['hash'] !== undefined || isEmailAddressChange(user.email, entity.email)) {
				assertFirstPartyRequest('Changing the password or the address of an account');
			}

			// Update password hash if provided
			if (entity['hash']) {
				entity['hash'] = await this.getPasswordHash(entity['hash']);
			}

			// A new address starts unconfirmed: the stored confirmation (and any pending link or code)
			// belongs to the previous mailbox. The address and the cleared confirmation are written
			// together, in one UPDATE after the rest of the profile (see moveToUnconfirmedAddress), so
			// the save leaves those columns alone.
			const newEmail = entity.email;
			const emailChanged = isEmailAddressChange(user.email, newEmail);
			if (emailChanged) {
				for (const column of ['email', ...Object.keys(UNCONFIRMED_EMAIL_STATE)]) {
					delete entity[column];
				}
			}

			// Somebody else now knows the password of this account, so signing in to it no longer says the person holds
			// the address: the account works as before, and its owner confirms the address again to reach their others.
			const isPasswordSetByAnother = !!entity['hash'] && String(currentUserId) !== String(id);
			if (isPasswordSetByAnother && !emailChanged && holdsProvenAddress(user)) {
				entity.emailToken = awaitingOwnerToken();
			}

			// A removed photo falls back to the placeholder a user created without one has (their initial).
			// The initial comes from the stored user, since the update may carry neither name nor address.
			// A user already showing the placeholder keeps it, so a repeated removal does not change its color.
			if (isAvatarRemoval(entity)) {
				entity.image = null;
				entity.imageUrl =
					!user.imageId && isPlaceholderImageUrl(user.imageUrl)
						? user.imageUrl
						: getUserDummyImage({
								...user,
								firstName: entity.firstName ?? user.firstName,
								// A user without an address (an agent) gets a placeholder without a letter, not an error.
								email: user.email ?? ''
							});
			}

			// Save the updated user entity
			await this.save(entity);

			if (emailChanged) {
				await this.moveToUnconfirmedAddress(id as ID, newEmail);
			}

			await this.liftAgentRestrictionsOnMoveIntoEEAOrUK(user, entity);

			// Return the updated user
			const updated = await this.findOneByWhereOptions({
				id: id as string,
				tenantId: RequestContext.currentTenantId()
			});

			if (emailChanged) {
				this.publishEmailChanged(updated);
			}

			return updated;
		} catch (error) {
			throw new ForbiddenException();
		}
	}

	/**
	 * Moves a user to a new, not yet confirmed address: the address and the cleared confirmation
	 * (with any pending link or code) are written in ONE UPDATE that always sets every listed column.
	 *
	 * Neither half can be left to another write. `save` cannot carry the reset: TypeORM only writes
	 * the columns that differ from the row it read just before, so a link/code or a confirmation
	 * stored for the previous address between that read and the write would survive next to the new
	 * address. And a reset issued after the new address is already stored would also erase a link and
	 * code a resend has meanwhile issued FOR the new address, so that message would arrive unusable.
	 *
	 * In one statement, a write for the previous address lands either before it (and is cleared by
	 * it) or after it (and no longer matches: see storeEmailVerificationCode and markEmailAsVerified),
	 * while a write for the new address can only land after it, and is kept.
	 */
	private async moveToUnconfirmedAddress(id: ID, email: string): Promise<void> {
		const values = { email, ...UNCONFIRMED_EMAIL_STATE };
		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				await this.mikroOrmRepository.nativeUpdate({ id }, values);
				return;
			case MultiORMEnum.TypeORM:
				await this.typeOrmRepository.update({ id }, values);
				return;
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
	}

	/**
	 * Stores a newly issued confirmation link and code — only while the account still holds the
	 * address they are being sent to.
	 *
	 * The code endpoint matches a stored code against the account's CURRENT address. Written by id
	 * alone, a code prepared for an address the user has just left would land next to the new address
	 * and confirm it without anyone receiving mail there.
	 *
	 * Goes straight to the repositories for the same reason as {@link claimEmailVerificationCode}:
	 * registration sends this from a public request, where `update()` with object criteria throws.
	 *
	 * @returns whether the link and code were stored (false: the account no longer holds `email`).
	 */
	async storeEmailVerificationCode(
		id: ID,
		email: string,
		values: { emailToken: string; code: string; codeExpireAt: Date }
	): Promise<boolean> {
		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				return (await this.mikroOrmUserRepository.nativeUpdate({ id, email } as any, values as any)) > 0;
			case MultiORMEnum.TypeORM: {
				const { affected } = await this.typeOrmUserRepository.update({ id, email }, values);
				// The WHERE clause is the guarantee; the count only decides whether the e-mail goes out.
				return affected !== 0;
			}
			default:
				throw new Error(`ORM type not implemented: ${this.ormType}`);
		}
	}

	/**
	 * Asks for the confirmation e-mail of a user's new address (see {@link UserEmailChangedEvent}).
	 * Never fails the profile update itself: the address is already saved as unconfirmed, and the user
	 * can request the e-mail again from the verification notice.
	 */
	private publishEmailChanged(user: IUser): void {
		if (!user?.id || !this._eventBus) {
			return;
		}
		try {
			this._eventBus.publish(new UserEmailChangedEvent(user));
		} catch (error) {
			new Logger(UserService.name).error(
				`Could not request the confirmation e-mail for user ${user.id}: ${error?.message}`
			);
		}
	}

	/**
	 * Issue #9873: a worker whose time zone moves into the EEA/UK must be able to exit and log out of
	 * the desktop agent, so lift (and record) any restriction on their employee records. Never fails
	 * the profile update itself.
	 */
	private async liftAgentRestrictionsOnMoveIntoEEAOrUK(previous: IUser, entity: User): Promise<void> {
		const timeZone = entity?.timeZone;
		if (!previous?.id || !timeZone || timeZone === previous.timeZone || !this._activityLogService) {
			return;
		}
		if (!isEEAOrUKRegion({ timeZone }) || isEEAOrUKRegion({ timeZone: previous.timeZone })) {
			return;
		}
		try {
			// Every employee record of the worker, in every organization: the right to exit and log out follows the
			// worker, not the organization of the token the profile was saved with.
			await runOutsideOrganizationBoundary(() =>
				liftEmployeeAgentRestrictions(
					this._employeeService,
					this._activityLogService,
					{ tenantId: RequestContext.currentTenantId(), userId: previous.id },
					`the worker's time zone moved into the EEA/UK (${timeZone})`
				)
			);
		} catch (error) {
			new Logger(UserService.name).error(
				`Could not lift agent exit/logout restrictions for user ${previous.id}: ${error?.message}`
			);
		}
	}

	async getAdminUsers(tenantId: string): Promise<User[]> {
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const items = await this.mikroOrmRepository.find(
					{ tenantId, role: { name: { $in: [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN] } } } as any,
					{ populate: ['role'] }
				);
				return items.map((entity) => this.serialize(entity)) as User[];
			}
			case MultiORMEnum.TypeORM:
				// typeorm-v1: the legacy `join` find-option was removed. The nested `where` on the
				// `role` relation already produces the join needed to filter by `role.name`, so the
				// explicit `leftJoin` is redundant.
				return await this.typeOrmRepository.find({
					where: {
						tenantId,
						role: {
							name: In([RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN])
						}
					}
				});
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
	}

	/**
	 * Updates the preferred language of the current user.
	 * @param {LanguagesEnum} preferredLanguage - The preferred language to update.
	 * @returns {Promise<IUser | UpdateResult>} - A promise that resolves to the updated user or update result.
	 */
	async updatePreferredLanguage(preferredLanguage: LanguagesEnum): Promise<IUser | UpdateResult> {
		try {
			const userId = RequestContext.currentUserId();
			return await this.update(userId, { preferredLanguage });
		} catch (err) {
			throw new NotFoundException(`The record was not found`, err);
		}
	}

	/**
	 * Updates the preferred component layout of the current user.
	 * @param {ComponentLayoutStyleEnum} preferredComponentLayout - The preferred component layout to update.
	 * @returns {Promise<IUser | UpdateResult>} - A promise that resolves to the updated user or update result.
	 */
	async updatePreferredComponentLayout(
		preferredComponentLayout: ComponentLayoutStyleEnum
	): Promise<IUser | UpdateResult> {
		try {
			const userId = RequestContext.currentUserId();
			return await this.update(userId, { preferredComponentLayout });
		} catch (err) {
			throw new NotFoundException(`The record was not found`, err);
		}
	}

	/**
	 * Merges a per-feature patch into the current user's stored UI preferences and persists it.
	 *
	 * SHALLOW merge per top-level feature key: each key present in `patch` replaces that feature's
	 * whole object (`null` removes it); other features stay untouched, so independent features
	 * never clobber each other. Only the CURRENT user (`RequestContext.currentUserId()`) can be
	 * written — the endpoint carries no id on purpose.
	 *
	 * @param patch - Feature-keyed objects to replace (see `IUserUiPreferencesUpdateInput`).
	 * @returns The merged preferences object as now stored.
	 * @throws BadRequestException on structurally invalid input or an oversized blob.
	 * @throws NotFoundException when the current user row cannot be read.
	 */
	async updateUiPreferences(patch: IUserUiPreferencesUpdateInput): Promise<IUserUiPreferences> {
		const userId = RequestContext.currentUserId();

		let clean: IUserUiPreferencesUpdateInput;
		try {
			clean = sanitizeUiPreferencesPatch(patch);
		} catch (error) {
			throw new BadRequestException(error?.message ?? 'Invalid uiPreferences patch');
		}

		let user: IUser;
		try {
			// TenantAwareCrudService scopes the lookup to the caller's tenant.
			user = await this.findOneByIdString(userId);
		} catch (err) {
			throw new NotFoundException(`The record was not found`, err);
		}

		const merged = mergeUiPreferences(user.uiPreferences, clean);
		try {
			assertUiPreferencesSize(merged);
		} catch (error) {
			throw new BadRequestException(error?.message);
		}

		// `repository.update()` bypasses entity subscribers, so the SQLite text column must be
		// serialized here (same rule as `ActivityLogService.create`). Postgres/MySQL drivers
		// serialize json/jsonb columns themselves.
		const value =
			isSqlite() || isBetterSqlite3() ? (JSON.stringify(merged) as unknown as IUserUiPreferences) : merged;
		await this.update(userId, { uiPreferences: value } as any);

		return merged;
	}

	/**
	 * Sets the current refresh token for the user.
	 *
	 * @param refreshToken - The refresh token to set.
	 * @param userId - The ID of the user for whom to set the refresh token.
	 * @returns The update result from the database operation.
	 */
	async setCurrentRefreshToken(refreshToken: string, userId: ID): Promise<UpdateResult> {
		// Hash the refresh token using PasswordHashService if provided
		const hashedToken = refreshToken ? await this._passwordHashService.hash(refreshToken) : refreshToken;

		// Scope update by both userId and tenantId for multi-tenant safety.
		// When tenantId is available, pass as FindOptionsWhere for scoped lookup.
		// Otherwise pass userId as string so TenantAwareCrudService.update() uses
		// findOneByIdString (which handles null RequestContext safely).
		const tenantId = RequestContext.currentTenantId();
		const criteria: string | FindOptionsWhere<User> = tenantId ? { id: userId, tenantId } : (userId as string);

		// Update the user's refresh token
		return (await this.update(criteria, { refreshToken: hashedToken })) as UpdateResult;
	}

	/**
	 * Removes the refresh token from the database for the current user (logout device).
	 *
	 * @returns The update result from the database operation.
	 */
	async removeRefreshToken(): Promise<UpdateResult> {
		const userId = RequestContext.currentUserId();
		const tenantId = RequestContext.currentTenantId();
		const criteria: FindOptionsWhere<User> = tenantId ? { id: userId, tenantId } : { id: userId };

		return (await this.update(criteria, { refreshToken: null })) as UpdateResult;
	}

	/**
	 * Updates the last login timestamp for a user.
	 *
	 * @param userId - The ID of the user for whom to set the last login time.
	 * @returns The update result from the database operation.
	 */
	async setUserLastLoginTimestamp(userId: ID): Promise<UpdateResult> {
		const lastLoginAt = new Date();
		const id = userId;

		// Update the last login time
		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				const updatedRow = await this.mikroOrmRepository.nativeUpdate({ id }, { lastLoginAt });
				return { affected: updatedRow } as UpdateResult;
			case MultiORMEnum.TypeORM:
				return await this.typeOrmRepository.update({ id }, { lastLoginAt });
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
	}

	/**
	 * Refuses a profile write that points the user at an organization they are not an active member of.
	 *
	 * `lastOrganizationId` is read as the organization the user works in: a token without an organization
	 * claim falls back to it (`RequestContext.currentOrganizationId()`, which the organization boundary confines
	 * the request to), and the next sign-in and token refresh scope their token to it. `PUT /user/:id` and the
	 * `updateUser` field write it from the body, and `PROFILE_EDIT` (every employee holds it) may edit one's
	 * own profile, so without this check a user could name any organization of the tenant and work inside it.
	 * `defaultOrganizationId` is the same kind of pointer (the MCP sign-in reads it) and follows the same rule.
	 *
	 * Each pointer is checked in both forms the entity accepts, the column and the relation object. Clearing a
	 * pointer, and restating the value already stored, need no check. The membership is the one
	 * `POST /auth/switch-organization` and the JWT strategy require: active and not archived, in the user's
	 * tenant. A tenant admin needs one too: the token minted for an organization they are not a member of is
	 * refused by the JWT strategy, so pointing an admin at it would only break their next sign-in.
	 *
	 * @param stored - The user as stored, before this write.
	 * @param entity - The profile write.
	 * @throws ForbiddenException when a pointer names an organization the user is not an active member of.
	 */
	private async assertOrganizationPreferencesAreMemberships(stored: IUser, entity: User): Promise<void> {
		const pointers = [
			['lastOrganizationId', 'lastOrganization'],
			['defaultOrganizationId', 'defaultOrganization']
		] as const;

		for (const [column, relation] of pointers) {
			const related = entity[relation];
			const stated = [entity[column], related && typeof related === 'object' ? related.id : undefined];

			for (const organizationId of stated) {
				if (organizationId === undefined || organizationId === null || organizationId === '') {
					continue;
				}
				if (String(organizationId) === String(stored[column])) {
					continue;
				}
				if (
					typeof organizationId !== 'string' ||
					!(await this.hasActiveOrganizationMembership(stored.id, organizationId, stored.tenantId))
				) {
					throw new ForbiddenException();
				}
			}
		}
	}

	/**
	 * Whether a user holds an active, non-archived membership of an organization of their tenant: the
	 * criteria `POST /auth/switch-organization` and the JWT strategy apply.
	 *
	 * Read by entity name through the repository's manager, as {@link resolveRoleName} reads roles: the user
	 * module does not depend on the user-organization module.
	 *
	 * @param userId - The user.
	 * @param organizationId - The organization.
	 * @param tenantId - The user's tenant.
	 * @returns True when an active membership exists; false when any argument is missing.
	 */
	public async hasActiveOrganizationMembership(userId: ID, organizationId: ID, tenantId: ID): Promise<boolean> {
		if (!userId || !organizationId || !tenantId) {
			return false;
		}

		const where = { userId, organizationId, tenantId, isActive: true, isArchived: false };

		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				return (await this.mikroOrmRepository.getEntityManager().count('UserOrganization', where as any)) > 0;
			case MultiORMEnum.TypeORM:
			default:
				return (await this.typeOrmRepository.manager.count('UserOrganization', { where: where as any })) > 0;
		}
	}

	/**
	 * The organization of a user's first active, non-archived membership in a tenant (oldest first): the default a
	 * sign-in scopes its token to when nothing else names an organization.
	 *
	 * Read by entity name through the repository's manager, as {@link hasActiveOrganizationMembership} is, so the
	 * tenant is the one passed in and not the request's: a workspace switch runs while the request still names the
	 * tenant being left, and a token refresh runs inside the organization boundary of the token being refreshed.
	 *
	 * @param userId - The user.
	 * @param tenantId - The tenant the membership must belong to.
	 * @returns The organization of the oldest active membership; null when there is none or an argument is missing.
	 */
	public async findFirstActiveOrganizationId(userId: ID, tenantId: ID): Promise<ID | null> {
		if (!userId || !tenantId) {
			return null;
		}

		type Membership = { organizationId?: ID; organization?: { id?: ID } } | null;
		const where = { userId, tenantId, isActive: true, isArchived: false };
		let membership: Membership;

		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				membership = (await this.mikroOrmRepository
					.getEntityManager()
					.findOne('UserOrganization', where as any, { orderBy: { createdAt: 'ASC' } as any })) as Membership;
				break;
			case MultiORMEnum.TypeORM:
			default:
				membership = (await this.typeOrmRepository.manager.findOne('UserOrganization', {
					where: where as any,
					order: { createdAt: 'ASC' } as any
				})) as Membership;
				break;
		}

		return membership?.organizationId ?? membership?.organization?.id ?? null;
	}

	/**
	 * Replaces the organization stored on a user (`lastOrganizationId`) that is no longer one of their memberships.
	 *
	 * The write is conditional on the stored value still being `staleOrganizationId`, so an organization the user
	 * switched to in the meantime is never overwritten.
	 *
	 * @param userId - The user.
	 * @param staleOrganizationId - The stored organization the user is no longer an active member of.
	 * @param organizationId - The organization to store instead, or null to clear it.
	 */
	public async replaceStaleLastOrganization(
		userId: ID,
		staleOrganizationId: ID,
		organizationId: ID | null
	): Promise<void> {
		const criteria = { id: userId, lastOrganizationId: staleOrganizationId };
		const partialEntity = { lastOrganizationId: organizationId ?? null };

		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				await this.mikroOrmRepository.nativeUpdate(criteria, partialEntity);
				break;
			case MultiORMEnum.TypeORM:
				await this.typeOrmRepository.update(criteria, partialEntity);
				break;
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
	}

	/**
	 * Persist the user's last organization and/or team preference.
	 *
	 * Only writes to the database when at least one value is truthy,
	 * and only includes truthy fields in the update payload to avoid
	 * accidentally clearing existing preferences.
	 *
	 * @param userId - The ID of the user to update.
	 * @param organizationId - Optional organization ID to set as last organization.
	 * @param teamId - Optional team ID to set as last team.
	 */
	async setLastOrganizationAndTeam(userId: ID, organizationId?: ID, teamId?: ID): Promise<void> {
		console.log(
			`[setLastOrganizationAndTeam] Called for user ${userId}, organizationId=${organizationId}, teamId=${teamId}`
		);

		// Build a partial payload containing only the truthy values
		const partialEntity: Partial<{ lastOrganizationId: ID; lastTeamId: ID }> = {
			...(organizationId && { lastOrganizationId: organizationId }),
			...(teamId && { lastTeamId: teamId })
		};

		// Skip the DB call if there is nothing to update
		if (Object.keys(partialEntity).length === 0) {
			console.log('[setLastOrganizationAndTeam] Nothing to update, skipping DB call');
			return;
		}

		try {
			console.log(`[setLastOrganizationAndTeam] Updating user ${userId} with payload:`, partialEntity);

			switch (this.ormType) {
				case MultiORMEnum.MikroORM:
					await this.mikroOrmRepository.nativeUpdate({ id: userId }, partialEntity);
					break;
				case MultiORMEnum.TypeORM:
					await this.typeOrmRepository.update({ id: userId }, partialEntity);
					break;
				default:
					throw new Error(`Not implemented for ${this.ormType}`);
			}

			console.log(`[setLastOrganizationAndTeam] Successfully updated preferences for user ${userId}`);
		} catch (error) {
			console.error(`[setLastOrganizationAndTeam] Error while updating preferences for user ${userId}:`, error);
		}
	}

	/**
	 * Atomically claims a user's email-verification code, enforcing single use.
	 *
	 * The code and its expiry stay in the WHERE clause, so the write is its own check: the first
	 * caller nulls the code and gets 1, and a request racing it matches nothing and gets 0. Keeping
	 * `codeExpireAt` in the predicate also closes the window where a lookup and a claim straddle
	 * the expiry boundary, which a claim scoped only by id and code would let through.
	 *
	 * This deliberately goes straight to the repositories rather than through `update()`. Email
	 * confirmation is a PUBLIC endpoint, and `TenantAwareCrudService.update` routes object criteria
	 * to `findOneByWhereOptions`, which dereferences `RequestContext.currentUser().tenantId` — on an
	 * unauthenticated request there is no current user, so that path throws. The tenant comes from
	 * the verified payload instead, which is both safe here and stricter than an id-only claim.
	 *
	 * @param id - The user whose code is being claimed.
	 * @param code - The verification code being consumed.
	 * @param tenantId - The tenant the code was issued for.
	 * @returns 1 if this call claimed the code, 0 if it was already used or has expired.
	 */
	async claimEmailVerificationCode(id: ID, code: string, tenantId: ID): Promise<number> {
		const now = new Date();

		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				return await this.mikroOrmUserRepository.nativeUpdate(
					emailVerificationClaimWhereMikroOrm(id, code, tenantId, now) as any,
					{ code: null, codeExpireAt: null } as any
				);
			case MultiORMEnum.TypeORM: {
				const { affected } = await this.typeOrmUserRepository.update(
					emailVerificationClaimWhere(id, code, tenantId, now),
					{ code: null, codeExpireAt: null }
				);
				return affected ?? 0;
			}
			default:
				throw new Error(`ORM type not implemented: ${this.ormType}`);
		}
	}

	/**
	 * Spends the sign-in code of one user to confirm an action of theirs (signing out their other sessions, changing
	 * their password or address), when it matches and has not expired.
	 *
	 * One conditional write checks and spends it, so two requests racing on one code cannot both pass: the code and its
	 * expiry stay in the WHERE clause, and only the first request matches the row. The same code, which the sign-in code
	 * e-mail gave every account of the address, is then spent on the address's other accounts too, as a sign-in spends
	 * it (`invalidateMagicCode`).
	 *
	 * @param userId - The user confirming the action.
	 * @param email - Their address.
	 * @param code - The code they sent.
	 * @param now - The time the code must not have expired at.
	 * @returns Whether the code matched and is now spent.
	 */
	async claimSignInCode(userId: ID, email: string, code: string, now: Date = new Date()): Promise<boolean> {
		const update = { code: null, codeExpireAt: null };
		let claimed: number;

		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				claimed = await this.mikroOrmUserRepository.nativeUpdate(
					{ id: userId, code, codeExpireAt: { $gte: now } },
					update
				);
				break;
			case MultiORMEnum.TypeORM: {
				const { affected } = await this.typeOrmUserRepository.update(
					{ id: userId, code, codeExpireAt: MoreThanOrEqual(now) },
					update
				);
				claimed = affected ?? 0;
				break;
			}
			default:
				throw new Error(`ORM type not implemented: ${this.ormType}`);
		}

		if (claimed === 0) {
			return false;
		}
		await this.invalidateMagicCode(email, code);
		return true;
	}

	/**
	 * Atomically claims the magic sign-in code for every user matching the given email and code.
	 *
	 * The code stays in the WHERE clause, which is what makes this the single-use claim rather
	 * than mere cleanup: the first caller nulls the code and gets a non-zero row count, and any
	 * request racing it matches nothing and gets 0. One email can exist in several tenants, so a
	 * winning claim may cover more than one row — hence a count rather than a boolean.
	 *
	 * Callers MUST gate on the return value before handing out sign-in tokens. Treating this as
	 * fire-and-forget cleanup lets two concurrent requests both authenticate off one code.
	 *
	 * @param email - The email address used for the sign-in.
	 * @param code  - The magic code being consumed.
	 * @returns The number of user rows claimed; 0 means the code was already consumed.
	 */
	async invalidateMagicCode(email: string, code: string): Promise<number> {
		// Common criteria and payload shared by both ORM adapters
		const where = magicCodeClaimWhere(email, code);
		const update = { code: null, codeExpireAt: null };

		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				return await this.mikroOrmUserRepository.nativeUpdate(where, update);
			case MultiORMEnum.TypeORM: {
				const { affected } = await this.typeOrmUserRepository.update(where, update);
				return affected ?? 0;
			}
			default:
				throw new Error(`ORM type not implemented: ${this.ormType}`);
		}
	}

	/**
	 * Get user if refresh token matches
	 *
	 * @param refreshToken
	 * @param payload
	 * @returns
	 */
	async getUserIfRefreshTokenMatches(refreshToken: string, payload: JwtPayload) {
		try {
			const { id, email, tenantId, role } = payload;
			let user: User;

			switch (this.ormType) {
				case MultiORMEnum.MikroORM: {
					const where: any = { id, email };
					if (isNotEmpty(tenantId)) where.tenantId = tenantId;
					if (isNotEmpty(role)) where.role = { name: role };

					user = (await this.mikroOrmRepository.findOneOrFail(where, {
						populate: ['role'],
						orderBy: { createdAt: 'DESC' as any }
					})) as any;
					break;
				}
				case MultiORMEnum.TypeORM: {
					const query = this.typeOrmRepository.createQueryBuilder('user');
					// typeorm-v1: the legacy `join` find-option was removed. Use an explicit query-builder
					// left join so the raw `"role"."name" = :role` filter below can resolve the alias.
					query.leftJoin('user.role', 'role');
					query.where((qb: SelectQueryBuilder<User>) => {
						qb.andWhere(
							new Brackets((web: WhereExpressionBuilder) => {
								web.andWhere(p(`"${qb.alias}"."id" = :id`), { id });
								web.andWhere(p(`"${qb.alias}"."email" = :email`), { email });
							})
						);
						qb.andWhere(
							new Brackets((web: WhereExpressionBuilder) => {
								if (isNotEmpty(tenantId)) {
									web.andWhere(p(`"${qb.alias}"."tenantId" = :tenantId`), { tenantId });
								}
								if (isNotEmpty(role)) {
									web.andWhere(p(`"role"."name" = :role`), { role });
								}
							})
						);
						qb.orderBy(p(`"${qb.alias}"."createdAt"`), 'DESC');
					});
					user = await query.getOneOrFail();
					break;
				}
				default:
					throw new Error(`Not implemented for ${this.ormType}`);
			}

			const isRefreshTokenMatching = await this._passwordHashService.verify(refreshToken, user.refreshToken);

			if (isRefreshTokenMatching) {
				return user;
			} else {
				throw new UnauthorizedException();
			}
		} catch (error) {
			throw new UnauthorizedException();
		}
	}

	/**
	 * Returns the emails of the given accounts whose stored password still verifies against the given
	 * password. One query for all candidates; used at boot to warn about seeded accounts that still
	 * use their published default password (GHSA-4r2r-mv32-3468).
	 *
	 * Best effort, and deliberately bounded: `email` is not unique across tenants, so the same seeded
	 * address can exist many times, while one verification is expensive on purpose (scrypt, or bcrypt
	 * at 12 rounds for a legacy hash). This runs before the API starts listening, so each candidate
	 * address is queried on its own and at most {@link MAX_ROWS_PER_ACCOUNT} of its rows are read and
	 * verified — every candidate gets looked at, and a boot cannot be held up.
	 *
	 * The cap makes a clean result non-conclusive: with the same address in more tenants than the cap,
	 * a vulnerable row can sit outside the sample. That is reported rather than hidden — `inconclusive`
	 * names the addresses whose rows filled the budget without a match, so the caller can say "not
	 * exhaustively checked" instead of implying "clean".
	 *
	 * @param candidates Account emails, each with the password to test.
	 * @returns `matches`, the emails that still use one of the given passwords (each reported once
	 * however many tenants hold it), and `inconclusive`, the emails whose search hit the row budget
	 * without matching.
	 */
	public async findAccountsUsingPasswords(
		candidates: ReadonlyArray<{ email: string; password: string }>
	): Promise<{ matches: string[]; inconclusive: string[] }> {
		// One Set of passwords per address: `getPublishedSeedAccounts()` can propose the same address
		// twice (the canonical one and the configured one), and a Map keeps one query per address while
		// still testing every password proposed for it. Insertion order is the candidate order.
		const passwordsByEmail = new Map<string, Set<string>>();
		for (const { email, password } of candidates) {
			if (!email) {
				continue;
			}
			const passwords = passwordsByEmail.get(email) ?? new Set<string>();
			passwords.add(password);
			passwordsByEmail.set(email, passwords);
		}

		const matches: string[] = [];
		const inconclusive: string[] = [];
		for (const [email, passwords] of passwordsByEmail) {
			const rows = await this.findUsersByEmail(email);
			// Re-checked against the row AND sliced again here, so a repository that ignored the filter
			// or the limit can neither cross-match one account's password onto another nor make the
			// expensive part unbounded.
			const relevant = rows.filter((row) => row?.email === email && !!row.hash).slice(0, MAX_ROWS_PER_ACCOUNT);
			if (await this.anyPasswordVerifies(relevant, passwords)) {
				matches.push(email);
			} else if (relevant.length >= MAX_ROWS_PER_ACCOUNT) {
				// The budget ran out before the rows did: there may be a vulnerable one past it.
				inconclusive.push(email);
			}
		}
		return { matches, inconclusive };
	}

	/**
	 * Reads at most {@link MAX_ROWS_PER_ACCOUNT} users with this exact email, with their hash.
	 *
	 * @param email The address to look up.
	 */
	private async findUsersByEmail(email: string): Promise<Array<Pick<User, 'email' | 'hash'>>> {
		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				// Raw entities, not `serialize()`d: serialization strips `hash`.
				return this.mikroOrmUserRepository.find({ email } as any, { limit: MAX_ROWS_PER_ACCOUNT });
			case MultiORMEnum.TypeORM:
			default:
				return this.typeOrmUserRepository.find({
					where: { email },
					select: { id: true, email: true, hash: true },
					take: MAX_ROWS_PER_ACCOUNT
				});
		}
	}

	/**
	 * Whether any of `passwords` verifies against any of the given rows' hashes. Stops at the first
	 * match, since one is enough to warn about the account.
	 *
	 * @param rows Rows already narrowed to one address and known to carry a hash.
	 * @param passwords The passwords to test.
	 */
	private async anyPasswordVerifies(
		rows: ReadonlyArray<Pick<User, 'hash'>>,
		passwords: Iterable<string>
	): Promise<boolean> {
		for (const row of rows) {
			for (const password of passwords) {
				if (await this._passwordHashService.verify(password, row.hash)) {
					return true;
				}
			}
		}
		return false;
	}

	/**
	 * Generates a hash from the provided password using PasswordHashService.
	 *
	 * @param password The password to hash.
	 * @returns A promise resolving to the hashed password.
	 */
	private async getPasswordHash(password: string): Promise<string> {
		return this._passwordHashService.hash(password);
	}

	/**
	 * Refuses a payload that assigns a role the caller may not grant.
	 *
	 * @param payload The payload that assigns the role. Its identifiers are extracted here, in every
	 *                form (`roleId`, `role` as an id string, `role: { id }`), so a caller cannot forget one.
	 * @throws BadRequestException When a role key does not reference a role, or an id does not resolve
	 *                             inside the caller's tenant.
	 * @throws ForbiddenException When SUPER_ADMIN is requested without `SUPER_ADMIN_EDIT`.
	 */
	public async assertCanAssignRoles(payload: IRoleAssignmentPayload): Promise<void> {
		// EVERY candidate is checked, not just the first: the entity carries both a `role` relation and a
		// flat `roleId` column, so a body sending a harmless `roleId` next to a privileged `role` must not
		// validate the harmless one. A role key that is present but references nothing throws inside
		// `extractRoleIds` rather than leaving an empty list that checks nothing (GHSA-x4mv-fhwj-g3rp).
		const candidates = extractRoleIds(payload);
		const canEditSuperAdmin = RequestContext.hasPermission(PermissionsEnum.SUPER_ADMIN_EDIT);
		for (const roleId of candidates) {
			assertRoleAssignmentAllowed(await this.resolveRoleName(roleId), canEditSuperAdmin);
		}
	}

	/**
	 * Resolves the name of a role of the caller's tenant from the database (by entity name, to avoid
	 * a role -> user -> role import cycle). Returns undefined for an unknown / foreign role.
	 *
	 * @param roleId The role id to resolve.
	 */
	public async resolveRoleName(roleId: ID): Promise<string | undefined> {
		if (!roleId) {
			return undefined;
		}
		const tenantId = RequestContext.currentTenantId();

		// Fail CLOSED with no tenant context. `...(tenantId ? { tenantId } : {})` would drop the
		// predicate entirely and resolve roles across every tenant in the database — the caller then
		// gets a name for a role it has no claim to, and the SUPER_ADMIN gate reads as satisfied.
		// An unresolved name makes `assertRoleAssignmentAllowed` throw, which is the safe outcome.
		if (!tenantId) {
			return undefined;
		}

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const role = await this.mikroOrmRepository
					.getEntityManager()
					.findOne('Role', { id: roleId, tenantId } as any);
				return (role as any)?.name;
			}
			case MultiORMEnum.TypeORM:
			default: {
				const role = await this.typeOrmRepository.manager.findOne('Role', {
					where: { id: roleId, tenantId } as any
				});
				return (role as any)?.name;
			}
		}
	}

	/**
	 * Refuses to remove or restore a Super Admin's account for a caller who may not edit Super Admins: the rule of
	 * `updateProfile`, and of the removal of a membership (`UserOrganizationDeleteHandler`).
	 *
	 * @param userId The account. One's own is never refused here.
	 * @throws ForbiddenException for a Super Admin's account; NotFoundException when the tenant has no such account.
	 */
	private async assertMayRemoveAccount(userId: ID): Promise<void> {
		const isOwnAccount = RequestContext.currentUserId() === userId;
		if (isOwnAccount || !isCallerKeptFromSuperAdmins()) {
			return;
		}
		// A soft-deleted account too: restoring one gives its access back.
		const user = await this.findOneByIdString(userId, { relations: { role: true }, withDeleted: true });
		assertNotAnotherSuperAdmin(user, 'Only a Super Admin can remove or restore the account of a Super Admin.');
	}

	/** Soft-deletes an account, see `assertMayRemoveAccount`. */
	public override async softRemove(
		id: ID,
		options?: IFindOneOptions<User>,
		saveOptions?: SaveOptions
	): Promise<User> {
		await this.assertMayRemoveAccount(id);
		return await super.softRemove(id, options, saveOptions);
	}

	/** Restores a soft-deleted account, see `assertMayRemoveAccount`. */
	public override async softRecover(
		id: ID,
		options?: IFindOneOptions<User>,
		saveOptions?: SaveOptions
	): Promise<User> {
		await this.assertMayRemoveAccount(id);
		return await super.softRecover(id, options, saveOptions);
	}

	/**
	 * To permanently delete your account from your Gauzy app:
	 *
	 * @param userId
	 * @param options
	 * @returns
	 */
	public async delete(userId: ID): Promise<DeleteResult> {
		// Deleting an account stays with the user's own session: DELETE /user/:id also admits ALL_ORG_EDIT, which a
		// third-party app's write scope reaches (owner decision Q12).
		assertFirstPartyRequest('Deleting a user account');

		const currentUserId = RequestContext.currentUserId();

		// If user don't have enough permission (CHANGE_SELECTED_EMPLOYEE).
		if (!RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE)) {
			// If user try to delete someone other user account, just denied the request.
			if (currentUserId != userId) {
				throw new ForbiddenException('You can not delete account for other users!');
			}
		}

		// Get user first to check email for demo protection
		const user = await this.findOneByIdString(userId);

		if (!user) {
			throw new ForbiddenException('User not found for this ID!');
		}

		await this.assertMayRemoveAccount(userId);

		// In demo environment, prevent deletion of default users
		validateUserDeletion(user.email);

		try {
			// TODO: Unassign all the task assigned to this user
			// Best to raise some event and handle it in the subscriber that remove tasks!
			const employee = await this._employeeService.findOneByUserId(user.id);
			if (employee) {
				await this._taskService.unassignEmployeeFromTeamTasks(employee.id);
			}

			// One transaction, with the user row locked (new references wait): first keep what the user created,
			// edited or approved in the workspace, and the shared rows that point at their member record - the
			// `ON DELETE CASCADE` on those columns deleted them for every member - then delete the user. A failure
			// rolls the detaching back with it.
			return await this.typeOrmRepository.manager.transaction(async (manager) => {
				if (!(await lockRowForUpdate(manager, 'user', user.id))) {
					throw new ForbiddenException('User not found for this ID!');
				}
				// Every member record of the user (all organizations, soft-deleted included) goes with it.
				const employeeIds = await employeeIdsOfUser(manager, user.id);
				await lockRowsForUpdate(manager, 'employee', employeeIds);
				await detachUserReferences(manager, user.id);
				await detachEmployeeReferences(manager, employeeIds);
				const result = await manager.delete(User, { id: user.id });
				if (!result.affected) {
					throw new ForbiddenException('User not found for this ID!');
				}
				return result;
			});
		} catch (error) {
			throw new ForbiddenException(error?.message);
		}
	}

	/**
	 * Batch-load users by IDs. The eager `image` relation automatically triggers
	 * ImageAssetSubscriber and UserSubscriber afterEntityLoad hooks,
	 * resolving fresh presigned URLs for user profile images.
	 *
	 * @param userIds - Array of user IDs to load.
	 * @returns A Map of user ID to User entity (with fresh imageUrl).
	 */
	async findUsersByIds(userIds: ID[]): Promise<Map<ID, IUser>> {
		if (!userIds.length) {
			return new Map();
		}

		const users = await this.find({
			where: { id: In(userIds) },
			relations: { image: true }
		});

		return new Map(users.map((user) => [user.id, user]));
	}
}
