import {
	Injectable,
	BadRequestException,
	ForbiddenException,
	Inject,
	NotAcceptableException,
	Optional
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { CommandBus } from '@nestjs/cqrs';
import { Cache } from 'cache-manager';
import { UpdateResult, FindManyOptions, Not, In, DeepPartial, FindOptionsWhere, SaveOptions } from 'typeorm';
import { pluck } from 'underscore';
import {
	RolesEnum,
	ITenant,
	IRole,
	IRolePermission,
	IImportRecord,
	IRolePermissionMigrateInput,
	IPagination,
	PermissionsEnum,
	IRolePermissions,
	ID
} from '@gauzy/contracts';
import { environment } from '@gauzy/config';
import { TenantAwareCrudService } from './../core/crud';
import { IFindOneOptions } from './../core/crud/icrud.service';
import { RequestContext } from './../core/context';
import { safeErrorMessage } from './../core/errors/database-error';
import { DATABASE_UNAVAILABLE_MESSAGE, isDatabaseUnavailableError } from './../core/errors/database-unavailable';
import { MultiORMEnum } from '../core/utils';
import { createNewMikroOrmEntity } from '../core/crud/mikro-orm-insert.helper';
import { ImportRecordUpdateOrCreateCommand } from './../export-import/import-record';
import { RolePermission } from './role-permission.entity';
import { Role } from '../role/role.entity';
import { RoleAuthorizationService } from './../role/role-authorization.service';
import { RoleService } from './../role/role.service';
import { DEFAULT_ROLE_PERMISSIONS } from './default-role-permissions';
import { getProvisionedGrants, isBuiltInPermission } from './provisioned-role-grants';
import { EMBED_TOKEN_PERMISSIONS } from '../embed/embed-session';
import { MikroOrmRolePermissionRepository } from './repository/mikro-orm-role-permission.repository';
import { TypeOrmRolePermissionRepository } from './repository/type-orm-role-permission.repository';

@Injectable()
export class RolePermissionService extends TenantAwareCrudService<RolePermission> {
	constructor(
		readonly typeOrmRolePermissionRepository: TypeOrmRolePermissionRepository,
		readonly mikroOrmRolePermissionRepository: MikroOrmRolePermissionRepository,
		private readonly _roleService: RoleService,
		private readonly _commandBus: CommandBus,
		@Optional() @Inject(CACHE_MANAGER) private readonly _cacheManager?: Cache
	) {
		super(typeOrmRolePermissionRepository, mikroOrmRolePermissionRepository);
	}

	/**
	 * Retrieves the permissions of the current user.
	 *
	 * @return {Promise<IPagination<RolePermission>>} A promise that resolves to a paginated list of RolePermission objects.
	 */
	async findMePermissions(): Promise<IRolePermissions> {
		const tenantId = RequestContext.currentTenantId();
		const roleId = RequestContext.currentRoleId();
		// An embed token acts with these of its role only (JwtStrategy): it is told those, not the role's whole list.
		const isEmbedToken = !!RequestContext.currentUser()?.embedCredentialId;

		return await this.find({
			where: {
				role: { id: roleId, tenantId },
				tenant: { id: tenantId },
				enabled: true,
				isActive: true,
				isArchived: false,
				...(isEmbedToken ? { permission: In([...EMBED_TOKEN_PERMISSIONS]) } : {})
			}
		});
	}

	/**
	 * GET all role-permissions using API filter
	 *
	 * @param filter
	 * @returns
	 */
	public async findAllRolePermissions(
		filter?: FindManyOptions<RolePermission>
	): Promise<IPagination<RolePermission>> {
		const tenantId = RequestContext.currentTenantId();
		const roleId = RequestContext.currentRoleId();

		/**
		 * Find current user role
		 */
		const role = await this._roleService.findOneByWhereOptions({
			id: roleId,
			tenantId
		});

		/**
		 * If, SUPER_ADMIN users try to retrieve all role-permissions allow them.
		 */
		if (role.name === RolesEnum.SUPER_ADMIN) {
			return await this.findAll(filter);
		}
		/**
		 * Only SUPER_ADMIN/ADMIN can have `PermissionsEnum.CHANGE_ROLES_PERMISSIONS` permission
		 * SUPER_ADMIN can retrieve all role-permissions for assign TENANT.
		 * ADMIN can retrieve role-permissions for lower roles (DATA_ENTRY, EMPLOYEE, CANDIDATE, MANAGER, VIEWER) & them self (ADMIN)
		 */
		if (RequestContext.hasPermission(PermissionsEnum.CHANGE_ROLES_PERMISSIONS)) {
			/**
			 * Retrieve all role-permissions except "SUPER_ADMIN" role
			 */
			const roles = (
				await this._roleService.findAll({
					select: ['id'],
					where: {
						name: Not(RolesEnum.SUPER_ADMIN),
						tenantId
					}
				})
			).items;
			if (!filter.where) {
				/**
				 * GET all role-permissions for (DATA_ENTRY, EMPLOYEE, CANDIDATE, MANAGER, VIEWER) roles them self (ADMIN), if specific role filter not used in API.
				 *
				 */
				filter['where'] = {
					roleId: In(pluck(roles, 'id')),
					tenantId
				};
			} else if (filter.where && filter.where['roleId']) {
				/**
				 * If, ADMIN try to retrieve "SUPER_ADMIN" role-permissions via API filter, not allow them.
				 * Retrieve current user role (ADMIN) all role-permissions.
				 */
				if (!pluck(roles, 'id').includes(filter.where['roleId'])) {
					filter['where'] = {
						roleId,
						tenantId
					};
				}
			}
			return await this.findAll(filter);
		}

		/**
		 * If (DATA_ENTRY, EMPLOYEE, CANDIDATE, MANAGER, VIEWER) roles users try to retrieve role-permissions.
		 * Allow only to retrieve current users role-permissions.
		 */
		filter['where'] = {
			roleId,
			tenantId
		};
		return await this.findAll(filter);
	}

	/**
	 * Create permissions for lower roles users
	 *
	 * @param partialEntity
	 * @returns
	 */
	public async createPermission(partialEntity: DeepPartial<IRolePermission>): Promise<IRolePermission> {
		try {
			const currentTenantId = RequestContext.currentTenantId();
			const currentRoleId = RequestContext.currentRoleId();

			/**
			 * Find current user role
			 */
			const role = await this._roleService.findOneByWhereOptions({
				id: currentRoleId,
				tenantId: currentTenantId
			});

			// The target role may arrive as `roleId` or as a plain `role` object (the role object in the DTO is never a
			// Role instance after class-transformer). Resolve it fail-closed: an undefined id used to be
			// dropped from the lookup and returned the FIRST role of the tenant, whose name is what the
			// SUPER_ADMIN / ADMIN checks below inspect.
			const roleId = partialEntity.roleId ?? partialEntity['role']?.['id'];
			if (!roleId) {
				throw new BadRequestException('roleId is required');
			}
			/**
			 * User try to create permission for below role
			 */
			const wantToCreatePermissionForRole = await this._roleService.findOneByIdString(roleId);
			/**
			 * If current user has SUPER_ADMIN
			 */
			if (role.name === RolesEnum.SUPER_ADMIN) {
				/**
				 * Reject request, if SUPER ADMIN try to create permissions for SUPER ADMIN role.
				 */
				if (
					wantToCreatePermissionForRole.name === RolesEnum.SUPER_ADMIN ||
					!RequestContext.hasPermission(PermissionsEnum.CHANGE_ROLES_PERMISSIONS)
				) {
					throw new NotAcceptableException('You can not change/add your permissions for SUPER_ADMIN');
				}
				this.assertMayGrant(role, partialEntity.permission, partialEntity.enabled);
				const created = await this.create(partialEntity);
				await this.forgetRoleState(roleId);
				return created;
			} else if (role.name === RolesEnum.ADMIN) {
				/**
				 * Reject request, if ADMIN try to create permissions for SUPER ADMIN role.
				 */
				if (wantToCreatePermissionForRole.name === RolesEnum.SUPER_ADMIN) {
					throw new NotAcceptableException(
						'You can not change your role to SUPER_ADMIN, please ask your SUPER_ADMIN to give you more permissions'
					);
				}

				/**
				 * Reject request, if ADMIN try to create permissions for ADMIN role.
				 */
				if (
					wantToCreatePermissionForRole.name === RolesEnum.ADMIN ||
					!RequestContext.hasPermission(PermissionsEnum.CHANGE_ROLES_PERMISSIONS)
				) {
					throw new NotAcceptableException(
						'You can not change/add your permissions to ADMIN, please ask your SUPER_ADMIN to give you more permissions'
					);
				}
				this.assertMayGrant(role, partialEntity.permission, partialEntity.enabled);
				const created = await this.create(partialEntity);
				await this.forgetRoleState(roleId);
				return created;
			}
			// Any other role (for example a custom role that was given CHANGE_ROLES_PERMISSIONS) used to fall through
			// with no answer: a 201 with an empty body and nothing written. Refuse it, as `updatePermission`,
			// `deletePermission`, `softRemove` and `softRecover` do.
			throw new ForbiddenException(
				`You can not add the permissions of ${wantToCreatePermissionForRole?.name ?? 'this role'}; please ask your SUPER_ADMIN.`
			);
		} catch (error) {
			throw new BadRequestException(error.message);
		}
	}

	public async updatePermission(
		id: string | FindOptionsWhere<IRolePermission>,
		partialEntity: DeepPartial<IRolePermission>
	): Promise<UpdateResult | IRolePermission> {
		try {
			const currentTenantId = RequestContext.currentTenantId();
			const currentRoleId = RequestContext.currentRoleId();

			/**
			 * Find current user role
			 */
			const role = await this._roleService.findOneByWhereOptions({
				id: currentRoleId,
				tenantId: currentTenantId
			});

			// The target role may arrive as `roleId` or as a plain `role` object (the role object in the DTO is never a
			// Role instance after class-transformer). Resolve it fail-closed: an undefined id used to be
			// dropped from the lookup and returned the FIRST role of the tenant, whose name is what the
			// SUPER_ADMIN / ADMIN checks below inspect.
			const roleId = partialEntity.roleId ?? partialEntity['role']?.['id'];
			if (!roleId) {
				throw new BadRequestException('roleId is required');
			}
			// The row's CURRENT role is held to the same rules as the role it is moved to (SEC-A-07): only the
			// target used to be checked, so `{ id: <a SUPER_ADMIN row>, roleId: <EMPLOYEE> }` moved the row away.
			const existing = await this.findOneByOptions({
				where: typeof id === 'string' ? { id } : (id as FindOptionsWhere<RolePermission>),
				relations: { role: true }
			});
			await this.assertMayChangePermissionsOf(existing?.role, 'change');
			/**
			 * User try to update permission for below role
			 */
			const wantToUpdatePermissionForRole = await this._roleService.findOneByIdString(roleId);
			if (role.name === RolesEnum.SUPER_ADMIN) {
				/**
				 * Reject request, if SUPER ADMIN try to update permissions for SUPER ADMIN role.
				 */
				if (
					wantToUpdatePermissionForRole.name === RolesEnum.SUPER_ADMIN ||
					!RequestContext.hasPermission(PermissionsEnum.CHANGE_ROLES_PERMISSIONS)
				) {
					throw new NotAcceptableException('You can not change/add your permissions for SUPER_ADMIN');
				}
				this.assertMayGrant(
					role,
					partialEntity.permission ?? existing.permission,
					partialEntity.enabled ?? existing.enabled
				);
				const updated = await this.update(id, partialEntity);
				await this.forgetRoleState(existing.roleId, roleId);
				return updated;
			} else if (role.name === RolesEnum.ADMIN) {
				/**
				 * Reject request, if ADMIN try to update permissions for SUPER ADMIN role.
				 */
				if (wantToUpdatePermissionForRole.name === RolesEnum.SUPER_ADMIN) {
					throw new NotAcceptableException(
						'You can not change your role to SUPER_ADMIN, please ask your SUPER_ADMIN to give you more permissions'
					);
				}

				/**
				 * Reject request, if ADMIN try to create permissions for ADMIN role.
				 */
				if (
					wantToUpdatePermissionForRole.name === RolesEnum.ADMIN ||
					!RequestContext.hasPermission(PermissionsEnum.CHANGE_ROLES_PERMISSIONS)
				) {
					throw new NotAcceptableException(
						'You can not change/add your permissions to ADMIN, please ask your SUPER_ADMIN to give you more permissions'
					);
				}
				this.assertMayGrant(
					role,
					partialEntity.permission ?? existing.permission,
					partialEntity.enabled ?? existing.enabled
				);
				const updated = await this.update(id, partialEntity);
				await this.forgetRoleState(existing.roleId, roleId);
				return updated;
			}
		} catch (err /*: WriteError*/) {
			throw new BadRequestException(err.message);
		}
	}

	/**
	 * DELETE role permissions
	 *
	 * @param id
	 * @returns
	 */
	public async deletePermission(id: string) {
		try {
			// The role rule `updatePermission`, `softRemove` and `softRecover` already apply, instead of a copy of
			// `createPermission`'s branches. A caller that is neither SUPER_ADMIN nor ADMIN used to fall through
			// with no answer at all, and a row without a readable role reached `.role.name` on `undefined`.
			// `findOneByOptions` raises NotFound for a missing row.
			const permRecord = await this.findOneByOptions({
				where: { id },
				relations: { role: true }
			});
			await this.assertMayChangePermissionsOf(permRecord?.role, 'delete');
			const deleted = await this.delete(id);
			await this.forgetRoleState(permRecord.roleId);
			return deleted;
		} catch (error /*: WriteError*/) {
			// The message, not the error, is the response: a plain `Error` (such as that TypeError) serialised to
			// `{}`. A database error is described by its driver code, never by its own text (table and column
			// names), and an unreachable database by the generic text, never by its host and port. Still a 400,
			// as every refusal of this method has been.
			throw new BadRequestException(
				isDatabaseUnavailableError(error) ? DATABASE_UNAVAILABLE_MESSAGE : safeErrorMessage(error)
			);
		}
	}

	/**
	 * Withdraws a permission row — under the same role rules as deleting it (SEC-A-07 = SEC-E-04).
	 *
	 * `createPermission`, `updatePermission` and `deletePermission` keep an ADMIN off the SUPER_ADMIN and ADMIN rows
	 * and a SUPER_ADMIN off the SUPER_ADMIN rows; the inherited soft-delete pair (`DELETE /role-permissions/:id/soft`,
	 * `PUT /:id/recover`, `softDeleteRolePermission`, `recoverRolePermission`) went straight to the base and skipped
	 * them — an ADMIN could withdraw the SUPER_ADMIN's rows (`CHANGE_ROLES_PERMISSIONS`, `ALL_ORG_EDIT`), locking the
	 * owner out, or restore ADMIN rows a SUPER_ADMIN had withdrawn to revoke them.
	 */
	public async softRemove(id: ID, options?: IFindOneOptions<RolePermission>, saveOptions?: SaveOptions): Promise<RolePermission> {
		const { row } = await this.assertMayChangePermissionRow(id, 'withdraw', false);
		const removed = await super.softRemove(id, options, saveOptions);
		await this.forgetRoleState(row.roleId);
		return removed;
	}

	/**
	 * Restores a withdrawn permission row — under the same role rules as creating it (SEC-A-07 = SEC-E-04).
	 */
	public async softRecover(id: ID, options?: IFindOneOptions<RolePermission>, saveOptions?: SaveOptions): Promise<RolePermission> {
		const { row, callerRole } = await this.assertMayChangePermissionRow(id, 'restore', true);
		// Restoring an enabled row grants its permission again.
		this.assertMayGrant(callerRole, row.permission, row.enabled);
		const recovered = await super.softRecover(id, options, saveOptions);
		await this.forgetRoleState(row.roleId);
		return recovered;
	}

	/** Lets an edit of these roles' permissions count from their next request. */
	private async forgetRoleState(...roleIds: ID[]): Promise<void> {
		await RoleAuthorizationService.forget(this._cacheManager, roleIds);
	}

	/**
	 * Refuses a change to a permission row whose role the caller may not change.
	 *
	 * @param id The row.
	 * @param verb What the change is, for the refusal.
	 * @param withDeleted Whether the row is read among withdrawn rows (a restore).
	 * @returns The row, and the caller's role.
	 */
	private async assertMayChangePermissionRow(
		id: ID,
		verb: string,
		withDeleted: boolean
	): Promise<{ row: RolePermission; callerRole: IRole | null }> {
		const row = await this.findOneByOptions({
			where: { id },
			relations: { role: true },
			...(withDeleted ? { withDeleted: true } : {})
		});
		const callerRole = await this.assertMayChangePermissionsOf(row?.role, verb);
		return { row, callerRole };
	}

	/**
	 * The role rule the permission writes share: a SUPER_ADMIN changes any role's permissions but SUPER_ADMIN's, an
	 * ADMIN any role's but SUPER_ADMIN's and ADMIN's, both only while holding `CHANGE_ROLES_PERMISSIONS`, and no other
	 * role changes any. A row whose role cannot be read is refused.
	 *
	 * @param target The role whose permissions would change.
	 * @param verb What the change is, for the refusal.
	 * @returns The caller's role.
	 * @throws ForbiddenException when the caller may not.
	 */
	private async assertMayChangePermissionsOf(
		target: Pick<IRole, 'name'> | null | undefined,
		verb: string
	): Promise<IRole | null> {
		const role = await this._roleService.findOneByWhereOptions({
			id: RequestContext.currentRoleId(),
			tenantId: RequestContext.currentTenantId()
		});
		const targetName = target?.name;
		const mayChange = RequestContext.hasPermission(PermissionsEnum.CHANGE_ROLES_PERMISSIONS);

		const allowed =
			!!targetName &&
			mayChange &&
			((role?.name === RolesEnum.SUPER_ADMIN && targetName !== RolesEnum.SUPER_ADMIN) ||
				(role?.name === RolesEnum.ADMIN && targetName !== RolesEnum.SUPER_ADMIN && targetName !== RolesEnum.ADMIN));

		if (!allowed) {
			throw new ForbiddenException(
				`You can not ${verb} the permissions of ${targetName ?? 'this role'}; please ask your SUPER_ADMIN.`
			);
		}
		return role ?? null;
	}

	/**
	 * Refuses to enable a permission the caller does not hold.
	 *
	 * The role rules above only say WHOSE permissions a caller may change; nothing bounded WHICH permissions they
	 * may turn on. An ADMIN could enable on a lower or custom role a permission only SUPER_ADMIN holds
	 * (`SUPER_ADMIN_EDIT`, `GLOBAL_SETTING`, `PAYMENT_PROVIDERS_EDIT`, ...), give that role to a user they control,
	 * and act with it. The settings page never offers those toggles to an ADMIN; this holds the API to the same line.
	 *
	 * SUPER_ADMIN is not bounded: it is the tenant's top role, no one in the tenant can change its rows, and a bound
	 * would only keep a permission it was never given out of the tenant altogether. Turning a permission off is
	 * never refused.
	 *
	 * @param callerRole The caller's role.
	 * @param permission The permission the row will carry.
	 * @param enabled Whether the row will be enabled.
	 * @throws ForbiddenException when the row would grant a permission the caller does not hold.
	 */
	private assertMayGrant(callerRole: Pick<IRole, 'name'> | null, permission?: string, enabled?: boolean): void {
		if (!enabled || callerRole?.name === RolesEnum.SUPER_ADMIN) {
			return;
		}
		if (!permission || !RequestContext.hasPermission(permission as PermissionsEnum)) {
			throw new ForbiddenException(`You can not grant ${permission ?? 'a permission'} you do not hold.`);
		}
	}

	public async updateRoles(tenant: ITenant, role: Role) {
		const { defaultEnabledPermissions } = DEFAULT_ROLE_PERMISSIONS.find(
			(defaultRole) => role.name === defaultRole.role
		);
		const rolePermissions = defaultEnabledPermissions.map((permission) => {
			const rolePermission = new RolePermission();
			rolePermission.roleId = role.id;
			rolePermission.permission = permission;
			rolePermission.enabled = true;
			rolePermission.tenant = tenant;
			return rolePermission;
		});
		await this.createMany(rolePermissions);
	}

	/**
	 * Writes the default permission rows of every role of the given tenants. A role is granted what the seed grants it:
	 * its platform defaults and each permission a loaded plugin declares for it with `defaultFor`.
	 *
	 * @param tenants - The tenants whose roles get their default permissions.
	 * @param options.onlyMissing - Skip every (role, permission) pair the tenant already holds, soft-deleted rows
	 * included, so their `enabled` flags stay as they are and the unique index is never hit: for a tenant an
	 * earlier, failed onboarding created.
	 */
	public async updateRolesAndPermissions(
		tenants: ITenant[],
		options: { onlyMissing?: boolean } = {}
	): Promise<IRolePermission[] & RolePermission[]> {
		if (!tenants.length) {
			return;
		}
		// removed permissions for all users in DEMO mode
		const deniedPermissions = [PermissionsEnum.ACCESS_DELETE_ACCOUNT, PermissionsEnum.ACCESS_DELETE_ALL_DATA];
		const rolesPermissions: IRolePermission[] = [];
		for await (const tenant of tenants) {
			const roles = (
				await this._roleService.findAll({
					where: {
						tenantId: tenant.id
					}
				})
			).items;
			const held = options.onlyMissing ? await this.heldPermissionPairs(tenant.id) : new Set<string>();
			for await (const role of roles) {
				const defaultPermissions = DEFAULT_ROLE_PERMISSIONS.find(
					(defaultRole) => role.name === defaultRole.role
				);
				const permissions = Object.values(PermissionsEnum).filter((permission: PermissionsEnum) =>
					environment.demo ? !deniedPermissions.includes(permission) : true
				);
				const granted = getProvisionedGrants(role.name);
				const pluginGrants = this.pluginOnlyGrants(granted);
				for await (const permission of [...permissions, ...pluginGrants]) {
					if (defaultPermissions && !held.has(`${role.id}:${permission}`)) {
						const rolePermission = new RolePermission();
						rolePermission.roleId = role.id;
						rolePermission.permission = permission;
						rolePermission.enabled = granted.has(permission);
						rolePermission.tenant = tenant;
						rolesPermissions.push(rolePermission);
					}
				}
			}
		}
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const em = this.mikroOrmRepository.getEntityManager();
				for (const { roleId, permission, enabled, tenant } of rolesPermissions) {
					const row = { roleId, permission, enabled, tenantId: tenant.id };
					const options = { partial: true, managed: true };
					em.persist(createNewMikroOrmEntity<RolePermission>(this.mikroOrmRepository, row, options));
				}
				await em.flush();
				break;
			}
			case MultiORMEnum.TypeORM:
			default:
				await this.typeOrmRepository.save(rolesPermissions);
				break;
		}
		return rolesPermissions;
	}

	/**
	 * The granted permissions only a plugin declares. Every platform permission gets a row for each role, on or off;
	 * a plugin permission gets a row only for a role it is granted to, so the plugin's own grant step can still give
	 * it to another role later by inserting the row that role lacks.
	 *
	 * @param granted - The permissions a role is granted.
	 */
	private pluginOnlyGrants(granted: ReadonlySet<string>): string[] {
		return [...granted].filter((permission) => !isBuiltInPermission(permission));
	}

	/**
	 * The (role, permission) pairs a tenant holds, soft-deleted rows included, as `roleId:permission` keys.
	 *
	 * @param tenantId - The tenant.
	 */
	private async heldPermissionPairs(tenantId: ID): Promise<Set<string>> {
		const rows = await this.find({ where: { tenantId }, withDeleted: true } as never);
		return new Set((rows ?? []).map((row) => `${row.roleId}:${row.permission}`));
	}

	public async migratePermissions(): Promise<IRolePermissionMigrateInput[]> {
		const permissions: IRolePermission[] = await this.find({
			where: {
				tenantId: RequestContext.currentTenantId()
			},
			relations: {
				role: true
			}
		});
		const payload: IRolePermissionMigrateInput[] = [];
		for await (const item of permissions) {
			const {
				id: sourceId,
				permission,
				role: { name },
				description
			} = item;
			payload.push({
				permission,
				description,
				isImporting: true,
				sourceId,
				role: name
			});
		}
		return payload;
	}

	public async migrateImportRecord(permissions: IRolePermissionMigrateInput[]) {
		let records: IImportRecord[] = [];
		const roles: IRole[] = (
			await this._roleService.findAll({
				where: {
					tenantId: RequestContext.currentTenantId()
				}
			})
		).items;

		for await (const item of permissions) {
			const { isImporting, sourceId } = item;
			if (isImporting && sourceId) {
				const { permission, role: name } = item;
				const role = roles.find((role: IRole) => role.name === name);

				const destination = await this.findOneByWhereOptions({
					tenantId: RequestContext.currentTenantId(),
					permission,
					roleId: role.id
				});
				if (destination) {
					records.push(
						await this._commandBus.execute(
							new ImportRecordUpdateOrCreateCommand({
								entityType: this.tableName,
								sourceId,
								destinationId: destination.id,
								tenantId: RequestContext.currentTenantId()
							})
						)
					);
				}
			}
		}
		return records;
	}

	/**
	 * Checks if the given role permissions are valid for the current tenant.
	 * @param permissions - An array of role permissions to check.
	 * @param includeRole - Optional parameter to include role-specific checks.
	 * @returns A Promise with a boolean indicating if the role permissions are valid.
	 * @throws Error if the ORM type is not implemented.
	 */
	public async checkRolePermission(
		tenantId: string,
		roleId: string,
		permissions: string[],
		includeRole: boolean = false
	): Promise<boolean> {
		switch (this.ormType) {
			case MultiORMEnum.TypeORM:
				// Create a query builder for the 'role_permission' entity
				const query = this.typeOrmRepository.createQueryBuilder('rp');
				// Add the condition for the current tenant ID
				query.where('rp.tenantId = :tenantId', { tenantId });

				// If includeRole is true, add the condition for the current role ID
				if (includeRole) {
					query.andWhere('rp.roleId = :roleId', { roleId });
				}

				// Add conditions for permissions, enabled, isActive, and isArchived
				query.andWhere('rp.permission IN (:...permissions)', { permissions });
				query.andWhere('rp.enabled = :enabled', { enabled: true });
				query.andWhere('rp.isActive = :isActive', { isActive: true });
				query.andWhere('rp.isArchived = :isArchived', { isArchived: false });

				// Execute the query and get the count
				const count = await query.getCount();

				// Return true if the count is greater than 0, indicating valid permissions
				return count > 0;

			// MikroORM implementation
			case MultiORMEnum.MikroORM:
				// Create a query builder for the 'RolePermission' entity
				const totalCount = await this.mikroOrmRepository.count({
					tenantId,
					...(includeRole ? { roleId } : {}),
					permission: { $in: [...permissions] },
					enabled: true,
					isActive: true,
					isArchived: false
				});

				// Return true if the count is greater than 0, indicating valid permissions
				return totalCount > 0;
			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
	}
}
