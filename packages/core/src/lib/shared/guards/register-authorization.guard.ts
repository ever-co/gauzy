import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { environment as env } from '@gauzy/config';
import { ICredentialRef, ID, IRole, IUser, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { Request } from 'express';
import { verify } from 'jsonwebtoken';
import { ExtractJwt } from 'passport-jwt';
import { RequestContext } from '../../core/context';
import { IAuthenticatedUser } from '../../core/context/types';
import { TypeOrmRoleRepository } from '../../role/repository/type-orm-role.repository';
import { MikroOrmRoleRepository } from '../../role/repository/mikro-orm-role.repository';
import { IRoleAuthorizationState, RoleAuthorizationService } from '../../role/role-authorization.service';
import { TypeOrmOrganizationRepository } from '../../organization/repository/type-orm-organization.repository';
import { MikroOrmOrganizationRepository } from '../../organization/repository/mikro-orm-organization.repository';
import { getORMType, MultiORMEnum } from '../../core/utils';
import { credentialOfAccessToken } from '../../auth/access-token-credential';
import { isAccessTokenPayload, JWT_ALGORITHMS } from '../../auth/purpose-token';
import { isOAuthAppTokenScopeEnforcementEnabled, readOAuthAppTokenGrant } from '../../auth/oauth-app-scope';
// A dependency-free helper file (no entity imports), so this does not close the `user/` import cycle
// described on `findCaller` below.
import { extractRoleIds } from '../../user/role-assignment.helper';

/**
 * Minimal user shape set on the request by this guard when the register route
 * is called with privileged fields by an authenticated admin. Ensures
 * RequestContext.currentTenantId() and related helpers are available for the rest of the request.
 */
export interface RegisterRequestUser {
	id: ID;
	tenantId: ID;
	roleId?: ID;
	/** The role the caller holds in the DATABASE, not the one their token claims. */
	role?: IRole;
	/** Enabled permissions of that role, so RequestContext.hasPermission() is answerable downstream. */
	permissions?: PermissionsEnum[];
}

/** The caller of the register route, authenticated as an active ADMIN or SUPER_ADMIN from the database. */
interface AuthenticatedAdministrator {
	caller: IUser;
	authorization: IRoleAuthorizationState;
	callerUserId: ID;
	callerTenantId: ID;
	/** The credential their token stands for; absent for their own session. */
	credential?: ICredentialRef;
}

/**
 * List of fields in the register request body that require the caller
 * to be an authenticated ADMIN or SUPER_ADMIN.
 *
 * If the request body contains NONE of these fields, the guard allows
 * the request through (pure public self-registration).
 *
 * If ANY of these fields are present, the guard verifies:
 *  1. A valid JWT is attached to the request
 *  2. The account it names is still active, and is ADMIN or SUPER_ADMIN according to the DATABASE
 *  3. If a roleId is provided, it belongs to the caller's tenant
 *  4. If an organizationId is provided, it belongs to the caller's tenant
 *  5. createdByUserId is overridden with the authenticated caller's ID
 */
const PRIVILEGED_FIELDS: string[] = ['roleId', 'organizationId', 'createdByUserId', 'featureAsEmployee'];

/**
 * Privileged fields that may appear nested inside `body.user`.
 */
const PRIVILEGED_USER_FIELDS: string[] = ['role', 'roleId', 'tenant', 'tenantId'];

/**
 * Extracts id from a relation field (object with id) or returns undefined.
 *
 * @param rel The relation field to extract the id from.
 * @returns The id of the relation field or undefined if the relation field is not an object with an id property.
 */
function getIdFromRelation(rel: unknown): string | undefined {
	if (rel == null || typeof rel !== 'object' || !('id' in rel)) return undefined;
	const id = (rel as { id: unknown }).id;
	return typeof id === 'string' ? id : undefined;
}

/**
 * Guard that protects the public registration endpoint
 *
 * The `/api/auth/register` endpoint is @Public() (no global AuthGuard).
 * This guard inspects the request body:
 *  - If no privileged fields are present → pure public registration → allow through.
 *  - If privileged fields are present → require a valid JWT whose user is, in the database, an
 *    active ADMIN/SUPER_ADMIN, and verify tenant isolation for any supplied roleId or organizationId.
 */
@Injectable()
export class RegisterAuthorizationGuard implements CanActivate {
	constructor(
		private readonly typeOrmRoleRepository: TypeOrmRoleRepository,
		private readonly mikroOrmRoleRepository: MikroOrmRoleRepository,
		private readonly typeOrmOrganizationRepository: TypeOrmOrganizationRepository,
		private readonly mikroOrmOrganizationRepository: MikroOrmOrganizationRepository,
		private readonly roleAuthorizationService: RoleAuthorizationService,
		private readonly moduleRef: ModuleRef
	) {}

	/**
	 * Loads the caller named by the token from the database.
	 *
	 * The user repository is resolved when the guard RUNS, not when this file is loaded. This file sits
	 * on the User entity's own module-initialization chain — `user.entity` -> `core/entities/internal`
	 * -> `import-history.subscriber` -> `core/file-storage` -> `tenant-setting.module` ->
	 * `role-permission.module` -> `role-permission.controller` -> `shared/guards` -> here — so a
	 * top-level import of anything under `user/` closes that cycle: the user repository is then
	 * evaluated while `user.entity` is still being initialized, `@InjectRepository(User)` receives
	 * `undefined`, and Nest fails with "A circular dependency has been detected inside
	 * @InjectRepository()". Deferring the import keeps the cycle open.
	 *
	 * @param id The user id carried by the token.
	 * @returns The user row, or null when it does not exist.
	 */
	private async findCaller(id: ID): Promise<IUser | null> {
		// Never look a user up by an empty id: TypeORM drops an `undefined` where value, so
		// `findOne({ where: { id: undefined } })` returns the FIRST row in the table.
		if (!id) {
			return null;
		}

		if (getORMType() === MultiORMEnum.MikroORM) {
			const { MikroOrmUserRepository } = await import('../../user/repository/mikro-orm-user.repository');
			const repository = this.moduleRef.get(MikroOrmUserRepository, { strict: false });
			return (await repository.findOne({ id })) as IUser;
		}

		const { TypeOrmUserRepository } = await import('../../user/repository/type-orm-user.repository');
		const repository = this.moduleRef.get(TypeOrmUserRepository, { strict: false });
		return await repository.findOne({ where: { id } });
	}

	/**
	 * Authenticates the caller of the register route as an active ADMIN or SUPER_ADMIN.
	 *
	 * Only the account id is taken from the token; whether the account is active and which role it holds are read
	 * from the DATABASE, never from the token's claims.
	 *
	 * @param token The bearer token of the request, or null when it carries none.
	 * @returns The caller, its DB-fresh authorization state and tenant.
	 * @throws ForbiddenException when there is no token, it is not a valid access token, it is a third-party
	 * application token, or the account is unknown, inactive, archived or neither ADMIN nor SUPER_ADMIN.
	 */
	private async authenticateAdministrator(token: string | null): Promise<AuthenticatedAdministrator> {
		if (!token) {
			throw new ForbiddenException(
				'Authentication required: privileged registration fields (role, tenant, organization) ' +
					'can only be used by authenticated administrators.'
			);
		}

		// Verify the JWT and extract the caller's identity. Only `id` is taken from the token: the
		// `role` and `tenantId` claims are resolved from the database below instead.
		let jwtPayload: { id: string };
		try {
			jwtPayload = verify(token, env.JWT_SECRET, { algorithms: JWT_ALGORITHMS }) as any;
		} catch {
			throw new ForbiddenException('Invalid or expired authentication token.');
		}

		// Only an ACCESS token authenticates the caller. A password-reset token also carries `id`
		// and is signed with the same secret (GHSA-28wv-vrxj-rp4q).
		if (!isAccessTokenPayload(jwtPayload)) {
			throw new ForbiddenException('Invalid or expired authentication token.');
		}

		// Creating accounts with roles is an administrator's role-gated action, which a third-party OAuth-app token
		// never reaches (owner decision Q12): JwtStrategy, which holds such a token to its scopes, does not run on this
		// @Public() route, so it is refused here.
		if (readOAuthAppTokenGrant(jwtPayload) && isOAuthAppTokenScopeEnforcementEnabled()) {
			throw new ForbiddenException(
				'Privileged registration fields cannot be used with a third-party application token.'
			);
		}

		const callerUserId = jwtPayload.id;

		// The route is @Public(), so JwtStrategy never runs for it and nothing has re-checked this
		// caller against the database. Do it here rather than trusting the token's `role` / `tenantId`
		// claims: those are frozen at issuance, so a demoted (or deactivated) admin would otherwise keep
		// creating users with assigned roles for the token's whole lifetime.
		const caller = await this.findCaller(callerUserId);

		// Same exact predicates as JwtStrategy and token issuance: an unknown (NULL) status is refused.
		if (!caller || caller.isActive !== true || caller.isArchived !== false) {
			throw new ForbiddenException('Invalid or expired authentication token.');
		}

		const authorization = await this.roleAuthorizationService.getAuthorizationState(caller.roleId);
		const callerRole = authorization?.role?.name as RolesEnum;
		const callerTenantId = caller.tenantId;

		if (!callerUserId || !callerTenantId || !callerRole) {
			throw new ForbiddenException('Authentication token is missing required claims (id, tenantId, role).');
		}

		// Only ADMIN and SUPER_ADMIN can use privileged registration fields
		if (callerRole !== RolesEnum.SUPER_ADMIN && callerRole !== RolesEnum.ADMIN) {
			throw new ForbiddenException(
				'Insufficient privileges: only ADMIN or SUPER_ADMIN can create users with assigned roles, tenants, or organizations.'
			);
		}

		return { caller, authorization, callerUserId, callerTenantId, credential: credentialOfAccessToken(jwtPayload) };
	}

	/**
	 * Whether the request carries the token of an active ADMIN or SUPER_ADMIN, decided exactly as for a privileged
	 * registration ({@link authenticateAdministrator}), but answering instead of throwing: a missing, invalid,
	 * expired, non-access or third-party application token, or any other account, answers false.
	 *
	 * `SelfRegistrationGuard` asks it only while the operator has closed registration, so that an administrator can
	 * still create a user through this route. Nothing is attached to the request.
	 *
	 * @param request The HTTP request, whose bearer token is read like `RequestContext.currentToken()` reads it.
	 */
	async isAdministratorRequest(request: Request): Promise<boolean> {
		const token = ExtractJwt.fromAuthHeaderAsBearerToken()(request);
		if (!token) {
			return false;
		}
		try {
			await this.authenticateAdministrator(token);
			return true;
		} catch (error) {
			if (error instanceof ForbiddenException) {
				return false;
			}
			throw error;
		}
	}

	/**
	 * Checks if the request is authorized to proceed.
	 *
	 * @param context The execution context.
	 * @returns A promise that resolves to a boolean indicating whether the request is authorized.
	 */
	async canActivate(context: ExecutionContext): Promise<boolean> {
		const request = context.switchToHttp().getRequest();
		const body = request.body || {};
		const userPayload = body.user || {};

		// Check if any privileged fields are present in the request body
		const hasPrivilegedTopLevel = PRIVILEGED_FIELDS.some(
			(field) => body[field] !== undefined && body[field] !== null
		);

		// Check if any privileged fields are present in the user payload
		const hasPrivilegedUser = PRIVILEGED_USER_FIELDS.some(
			(field) => userPayload[field] !== undefined && userPayload[field] !== null
		);

		// If no privileged fields → pure public self-registration → allow through
		if (!hasPrivilegedTopLevel && !hasPrivilegedUser) {
			return true;
		}

		// --- Privileged fields detected: require authenticated ADMIN/SUPER_ADMIN ---
		const { caller, authorization, callerUserId, callerTenantId, credential } =
			await this.authenticateAdministrator(RequestContext.currentToken());

		// Get ORM type from request context
		const ormType = getORMType();

		// Validate tenant isolation for EVERY role identifier nested in user — `roleId`, and `role` as an
		// object or a bare id string. Picking one with `roleId ?? role.id` left the other unchecked here,
		// so the guard's tenant isolation silently depended on the handler's second look
		// (GHSA-hjcg-633x-qq74 hardening; the string form is GHSA-x4mv-fhwj-g3rp). A role key that is
		// present but references nothing is refused with a 400 by `extractRoleIds`.
		for (const targetRoleId of extractRoleIds(body.user)) {
			try {
				const whereCondition = {
					id: targetRoleId,
					tenantId: callerTenantId
				};

				const role = await (ormType === MultiORMEnum.MikroORM
					? this.mikroOrmRoleRepository.findOneOrFail(whereCondition)
					: this.typeOrmRoleRepository.findOneByOrFail(whereCondition));

				// Verify the target role belongs to the caller's tenant
				if (role.tenantId !== callerTenantId) {
					throw new ForbiddenException(
						'Tenant isolation violation: the specified role does not belong to your tenant.'
					);
				}
			} catch (error) {
				if (error instanceof ForbiddenException) {
					throw error;
				}
				// Do not leak whether role exists in another tenant
				throw new ForbiddenException('The specified role does not exist.');
			}
		}

		// Validate tenant isolation for organizationId (top-level)
		const targetOrganizationId = body.organizationId;
		if (targetOrganizationId && typeof targetOrganizationId === 'string') {
			try {
				const whereCondition = {
					id: targetOrganizationId,
					tenantId: callerTenantId
				};

				const organization = await (ormType === MultiORMEnum.MikroORM
					? this.mikroOrmOrganizationRepository.findOneOrFail(whereCondition)
					: this.typeOrmOrganizationRepository.findOneByOrFail(whereCondition));

				// Verify the target organization belongs to the caller's tenant
				if (organization.tenantId !== callerTenantId) {
					throw new ForbiddenException(
						'Tenant isolation violation: the specified organization does not belong to your tenant.'
					);
				}
			} catch (error) {
				if (error instanceof ForbiddenException) {
					throw error;
				}
				// Do not leak whether org exists in another tenant
				throw new ForbiddenException('The specified organization does not exist.');
			}
		}

		// Validate tenant isolation for tenantId (nested in user)
		const targetTenantId = body.user?.tenantId ?? getIdFromRelation(body.user?.tenant);
		if (targetTenantId && targetTenantId !== callerTenantId) {
			throw new ForbiddenException(
				'Tenant isolation violation: you can only create users within your own tenant.'
			);
		}

		// Security: Always override createdByUserId with the authenticated caller's ID.
		// Never trust client-provided values for this field.
		body.createdByUserId = callerUserId;

		// Set request.user so RequestContext.currentTenantId() is available for the rest of the request.
		// The register route is @Public(), so the JWT strategy never runs and never sets req.user.
		// Without this, RoleShouldExistConstraint (and anything else using RequestContext) sees no tenant.
		const user: RegisterRequestUser = {
			id: caller.id,
			tenantId: callerTenantId,
			roleId: caller.roleId,
			role: authorization.role,
			permissions: authorization.permissions
		};

		// What JwtStrategy does on every other route: the handler asks `RequestContext.hasPermission` before it creates a
		// SUPER_ADMIN, and a caller held to fewer permissions than their role grants must not pass that here.
		// They are asked about the caller as loaded, as they are there; the request keeps the few fields above.
		if (this.roleAuthorizationService.hasContributors) {
			const { role, permissions, permissionContribution, authorizationFlags } =
				await this.roleAuthorizationService.attachAuthorizationState(
					{ ...caller, ...user } as IAuthenticatedUser,
					credential
				);
			Object.assign(user, { role, permissions, permissionContribution, authorizationFlags });
		}

		(request as { user?: RegisterRequestUser }).user = user;

		return true;
	}
}
