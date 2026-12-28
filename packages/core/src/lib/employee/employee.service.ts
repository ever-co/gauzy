import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Injectable,
	NotFoundException
} from '@nestjs/common';
import {
	Brackets,
	DeleteResult,
	EntityManager,
	FindManyOptions,
	FindOneOptions,
	FindOptionsWhere,
	In,
	SelectQueryBuilder,
	WhereExpressionBuilder
} from 'typeorm';
import * as moment from 'moment';
import { SOFT_DELETABLE_FILTER } from 'mikro-orm-soft-delete';
import {
	IBasePerTenantAndOrganizationEntityModel,
	ID,
	IDateRangePicker,
	IEmployee,
	IEmployeePresence,
	IEmployeePresenceInput,
	IFindMembersInput,
	IPagination,
	PermissionsEnum,
	BaseEntityEnum,
	EmployeeKindEnum,
	IAgentEmployee,
	IAgentEmployeeCreateInput,
	IEmployeePayRate,
	IEmployeeUpdateInput,
	RolesEnum
} from '@gauzy/contracts';
import { isNotEmpty } from '@gauzy/utils';
import { RequestContext } from '../core/context';
import {
	andWithinOrganizationBoundary,
	BaseQueryDTO,
	mikroOrmOrganizationBoundary,
	TenantAwareCrudService
} from './../core/crud';
import { IPartialEntity } from './../core/crud/icrud.service';
import { sanitizeRichHtml } from './../core/html-sanitizer';
import {
	flatten,
	getDateRangeFormat,
	LegacyFindOneOptions,
	mikroOrmContains,
	MultiORMEnum,
	parseFindOptionsRelations,
	parseSortOrder,
	resolveRequestedPage,
	splitKeywords
} from './../core/utils';
import { prepareSQLQuery as p } from './../database/database.helper';
import { MikroOrmEmployeeRepository } from './repository/mikro-orm-employee.repository';
import { TypeOrmEmployeeRepository } from './repository/type-orm-employee.repository';
import { Employee } from './employee.entity';
import { NO_ACCESSIBLE_EMPLOYEE_ID } from './managed-employee.service';
import { FavoriteService } from '../core/decorators';
import { EmployeeAgentProfile, Organization, Role, Tenant, User } from '../core/entities/internal';
import { writeAgentProfile } from '../employee-agent-profile/employee-agent-profile.service';
import { recountMembersOfEmployeeProjects } from '../organization-project/organization-project-members-count';
import { defaultAgentEmail, findOneForUpdate, isAgentEmail, isEmployeeKind } from './agent-employee';
import { withoutAssignedComments } from '../comment/assigned-comments';
import { assertCurrentUserBelongsToOrganization } from '../user-organization/assert-organization-membership';
import { callerEmployeeId, changesPayRate, findStoredPayRates, mayReadPayRateOf } from './pay-rate';
import { isSameId } from './own-rates';
import { assertNotAnotherSuperAdmin, isCallerKeptFromSuperAdmins } from '../user/super-admin-access';
import { keepsTimeLogRates, MemberRatesSent, repriceMemberTime } from '../time-tracking/time-log/time-log-repricing';
import {
	JoinTrackingSwitchWrite,
	writeUnderTrackingSwitchAsSeen
} from '../time-tracking/timer/tracking-switch-as-seen';

/**
 * Columns the employees table can be sorted by. Any other `order` key from the query string is ignored.
 */
const SORTABLE_COLUMNS = ['averageIncome', 'averageExpenses', 'averageBonus', 'isTrackingEnabled'] as const;

@FavoriteService(BaseEntityEnum.Employee)
@Injectable()
export class EmployeeService extends TenantAwareCrudService<Employee> {
	constructor(
		readonly typeOrmEmployeeRepository: TypeOrmEmployeeRepository,
		readonly mikroOrmEmployeeRepository: MikroOrmEmployeeRepository
	) {
		super(typeOrmEmployeeRepository, mikroOrmEmployeeRepository);
	}

	/**
	 * Creates (or, via the update command handlers, upserts) an employee record, sanitizing the
	 * rich-text `description` HTML through the shared server-side allowlist before persisting.
	 * `Employee.description` is rendered with `[innerHTML]` on the PUBLIC organization page, so
	 * every write path must be sanitized (see `sanitizeRichHtml`).
	 *
	 * The comments the employee is assigned (`assignedComments`) are never written here: a comment is assigned
	 * through the comment API, where its record's policy decides (see `withoutAssignedComments`).
	 *
	 * @param entity - The employee data to persist.
	 * @returns The persisted employee.
	 */
	public async create(entity: IPartialEntity<Employee>): Promise<Employee> {
		const employee = withoutAssignedComments(entity);
		const input = employee as { description?: string };
		if (typeof input.description === 'string') {
			input.description = sanitizeRichHtml(input.description);
		}
		return await super.create(employee);
	}

	/**
	 * Runs a write of the employee under the tracking switch the caller's screen showed (`expectedIsTrackingEnabled`,
	 * ever-co/ever-gauzy#11830): the employee is read again under lock in the write's transaction, and the write is made
	 * there only when their switch is still the one the screen showed, so another admin's switch saved after the
	 * caller's check is never undone (see `writeUnderTrackingSwitchAsSeen`). A switch stored without a value reads as
	 * off, as the timer reads it. Without an expectation, the write runs as before.
	 *
	 * @param id The employee.
	 * @param expected The switch the caller's screen showed, if it says.
	 * @param write The write, made on the service it is given: on TypeORM, a view of this one in the transaction.
	 * `join` puts another service's writes in the same transaction.
	 * @returns What the write answered.
	 * @throws ConflictException With the code TRACKING_SWITCH_CHANGED when the stored switch differs; nothing is written.
	 */
	public async writeUnderTrackingSwitchAsSeen<R>(
		id: ID,
		expected: boolean | null | undefined,
		write: (service: EmployeeService, join: JoinTrackingSwitchWrite) => Promise<R>
	): Promise<R> {
		return await writeUnderTrackingSwitchAsSeen(
			this,
			{ typeOrm: this.typeOrmEmployeeRepository, mikroOrm: this.mikroOrmEmployeeRepository },
			{ id, tenantId: RequestContext.currentTenantId() ?? undefined },
			(isTrackingEnabled) => isTrackingEnabled === true,
			expected,
			write
		);
	}

	/**
	 * Records a presence heartbeat for the employee of the signed-in user, and only that one: the id
	 * never comes from the request. The time is taken from the server clock so a client with a wrong
	 * clock cannot make itself look online.
	 *
	 * @param input - Whether the client saw no user input for a while.
	 * @returns The presence as stored.
	 */
	public async updatePresence({ isIdle }: IEmployeePresenceInput): Promise<IEmployeePresence> {
		const employeeId = RequestContext.currentUser()?.employeeId;
		if (!employeeId) {
			throw new ForbiddenException('Only an employee can report presence.');
		}

		const presence: IEmployeePresence = { lastSeenAt: new Date(), isIdle };
		await this.update(employeeId, presence);

		return presence;
	}

	/**
	 * Provisions an agent employee: an `Employee` with `kind = 'agent'`, the `User` behind it, and
	 * (when stated) its agent profile, in one transaction. **Used by integrations only** (the Ever Works
	 * integration turns each Ever Works agent into one); no route calls it.
	 *
	 * What makes an agent different from a person filed through `POST /employee`:
	 * - its user has **no password** (`hash = null`), so password sign-in never matches it, and a login
	 *   identity under the reserved `.invalid` top-level domain (`agent-<id>@agents.invalid` by default;
	 *   any other address is refused), so no mail — welcome, password reset, sign-in code — can reach it;
	 * - **no welcome email** is sent and **no invite** is needed;
	 * - time tracking and screenshots are **off**, and no pay fields are set;
	 * - its user gets the tenant's `EMPLOYEE` role, and no organization membership (it never signs in).
	 *
	 * Idempotent on the email: when an agent employee with this email already exists in the organization it
	 * is returned as is (`created: false`; a deleted one is refused with 409 so the caller decides to recover
	 * it), and two overlapping calls for the same agent create it once (the tenant row is locked for the
	 * transaction on Postgres and MySQL; SQLite allows one writer at a time). An existing account is reused
	 * only when it already stands behind an agent of another organization of the tenant; an address that
	 * belongs to a person, to a user with a password, or to any other account is refused rather than turned
	 * into an agent. The reverse holds on `POST /employee`, which refuses to file a person on the account of
	 * an agent ({@link assertNotAgentAccount}).
	 *
	 * @param input The agent to provision. `tenantId` and `organizationId` are required and must agree.
	 * @returns The agent employee, its profile (or `null`) and whether it was created now.
	 */
	public async createAgentEmployee(input: IAgentEmployeeCreateInput): Promise<IAgentEmployee> {
		const { tenantId, organizationId } = input ?? ({} as IAgentEmployeeCreateInput);
		if (!tenantId || !organizationId) {
			throw new BadRequestException('An agent employee needs a tenant and an organization.');
		}
		const name = typeof input.name === 'string' ? input.name.trim() : '';
		if (!name) {
			throw new BadRequestException('An agent employee needs a name.');
		}
		const email = (input.email ?? defaultAgentEmail()).trim().toLowerCase();
		if (!isAgentEmail(email)) {
			throw new BadRequestException(
				'The email of an agent must be under the reserved ".invalid" top-level domain.'
			);
		}

		return await this.typeOrmRepository.manager.transaction(async (manager: EntityManager) => {
			// The TENANT row is locked for the transaction (Postgres, MySQL): two overlapping calls for the same
			// agent — in one organization or in two of the tenant, since the account is looked up by tenant and
			// email — would otherwise both find no user and both create one. The second call waits here, then
			// finds what the first created.
			await findOneForUpdate(manager, Tenant, { id: tenantId });
			const organization = await manager.findOne(Organization, { where: { id: organizationId, tenantId } });
			if (!organization) {
				throw new NotFoundException('The organization does not exist in this tenant.');
			}

			let user = await manager.findOne(User, { where: { email, tenantId } });
			if (user) {
				// Every engagement of this account in the tenant, retired ones included.
				const employees = await manager.find(Employee, {
					where: { userId: user.id, tenantId },
					withDeleted: true
				});

				const existing = employees.find((employee) => employee.organizationId === organizationId);
				if (existing) {
					if (existing.kind !== EmployeeKindEnum.AGENT) {
						throw new ConflictException('This email belongs to a person, not an agent.');
					}
					// A deleted agent is not silently handed back as provisioned: the caller decides whether to
					// recover it (`softRecoverById`), which keeps an administrator's deletion visible.
					if (existing.deletedAt) {
						throw new ConflictException('This agent employee was deleted; recover it to use it again.');
					}
					const profile = await manager.findOne(EmployeeAgentProfile, {
						where: { employeeId: existing.id, tenantId }
					});
					return { employee: existing, profile: profile ?? null, created: false };
				}

				// An account is reused only when it already stands behind an agent (the same agent, mapped into
				// another organization of the tenant): never a person's account, never one that can sign in.
				if (user.hash) {
					throw new ConflictException('This email belongs to a user with a password.');
				}
				if (employees.some((employee) => employee.kind !== EmployeeKindEnum.AGENT)) {
					throw new ConflictException('This email belongs to a person, not an agent.');
				}
				if (employees.length === 0) {
					throw new ConflictException('This email belongs to a user that is not an agent.');
				}

				// The account of an agent carries the tenant's EMPLOYEE role.
				if (!user.roleId) {
					const role = await this.findEmployeeRole(manager, tenantId);
					user = await manager.save(User, Object.assign(user, { role, roleId: role.id }));
				}
			} else {
				const role = await this.findEmployeeRole(manager, tenantId);
				user = await manager.save(
					User,
					manager.create(User, {
						tenantId,
						tenant: { id: tenantId },
						role,
						roleId: role.id,
						firstName: name,
						lastName: '',
						email,
						hash: null,
						...(input.imageUrl ? { imageUrl: input.imageUrl } : {})
					} as Partial<User>)
				);
			}

			const employee = await manager.save(
				Employee,
				manager.create(Employee, {
					tenantId,
					tenant: { id: tenantId },
					organizationId,
					organization: { id: organizationId },
					user,
					userId: user.id,
					kind: EmployeeKindEnum.AGENT,
					isActive: true,
					isArchived: false,
					isTrackingEnabled: false,
					allowScreenshotCapture: false,
					...(input.shortDescription ? { short_description: input.shortDescription.slice(0, 200) } : {})
				} as Partial<Employee>)
			);

			const profile = input.profile ? await writeAgentProfile(manager, employee, input.profile) : null;

			return { employee, profile, created: true };
		});
	}

	/**
	 * Refuses to file a person on the account of an agent. `POST /employee` reuses an existing account (found
	 * by email, or named by `userId`) and files it as a `human` employee of the organization; the account
	 * behind an agent — one with an agent employee in any organization of the tenant, retired ones included —
	 * must not become a person who is paid, counted and invited.
	 *
	 * @param userId The account the new employee would stand on.
	 * @param tenantId The tenant. Without one (no request tenant), the agent employees of the account are
	 * looked for in every tenant: a user id belongs to one tenant, so the answer is the same, and the check
	 * never becomes a no-op.
	 * @throws ConflictException when the account stands behind an agent employee.
	 */
	public async assertNotAgentAccount(userId: ID, tenantId: ID): Promise<void> {
		const agents = await this.typeOrmRepository.count({
			where: { userId, ...(tenantId ? { tenantId } : {}), kind: EmployeeKindEnum.AGENT },
			withDeleted: true
		});
		if (agents > 0) {
			throw new ConflictException(
				'This user stands behind an agent employee; an agent is not filed as a person.'
			);
		}
	}

	/**
	 * Refuses to file a person for the account behind a member without an account (ever-co/ever-gauzy#11913). That
	 * account is made for its member alone: it never signs in (the access-token guard reads only the member it finds),
	 * and a claim or a merge retires it with the member. The person is reached by claiming or merging the member.
	 *
	 * @param userId The account to file a person for.
	 * @param tenantId The tenant.
	 * @throws ConflictException when the account stands behind a member without an account.
	 */
	public async assertNotPlaceholderAccount(userId: ID, tenantId: ID): Promise<void> {
		const placeholders = await this.typeOrmRepository.count({
			where: { userId, ...(tenantId ? { tenantId } : {}), isPlaceholder: true },
			// A removed placeholder still stands on the account, and a recovery brings it back.
			withDeleted: true
		});
		if (placeholders > 0) {
			throw new ConflictException(
				'This user stands behind a member without an account: claim or merge that member instead.'
			);
		}
	}

	/**
	 * The tenant's `EMPLOYEE` role, which the account of an agent employee carries.
	 *
	 * @param manager The transaction manager.
	 * @param tenantId The tenant.
	 * @throws NotFoundException when the tenant has no such role.
	 */
	private async findEmployeeRole(manager: EntityManager, tenantId: ID): Promise<Role> {
		const role = await manager.findOne(Role, { where: { name: RolesEnum.EMPLOYEE, tenantId } });
		if (!role) {
			throw new NotFoundException('The tenant has no EMPLOYEE role.');
		}
		return role;
	}

	/**
	 * Finds members based on provided options.
	 *
	 * @param options - The options to filter members.
	 * @param employeeIds - Narrows the list to these employees (a caller's colleagues); not a client input.
	 * @returns A pagination object containing the list of members and total count.
	 */
	async findMembers(options: IFindMembersInput, employeeIds?: ID[]): Promise<IPagination<IEmployee>> {
		const { organizationId, organizationTeamId, organizationProjectId } = options;
		const tenantId = RequestContext.currentTenantId() || options.tenantId;

		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				const mWhere: any = {
					tenantId,
					organizationId,
					isActive: true,
					isArchived: false,
					user: { isActive: true, isArchived: false }
				};

				if (organizationProjectId) {
					mWhere.projects = { organizationProjectId };
				}
				if (organizationTeamId) {
					mWhere.teams = { organizationTeamId };
				}
				if (employeeIds) {
					mWhere.id = { $in: employeeIds };
				}

				const [mItems, mTotal] = await this.mikroOrmRepository.findAndCount(mWhere, {
					populate: ['user'] as any[],
					fields: [
						'id',
						'isActive',
						'isArchived',
						'userId',
						'isOnline',
						'isAway',
						'isPlaceholder',
						'placeholderEmail'
					] as any[]
				});
				return { items: mItems.map((item) => this.serialize(item)), total: mTotal };

			case MultiORMEnum.TypeORM:
				// Create a query builder for the Employee entity
				const query = this.typeOrmEmployeeRepository.createQueryBuilder('employee');
				query.leftJoin('employee.user', 'user');

				// Set pagination options and selected table properties/fields
				query.setFindOptions({
					select: {
						id: true,
						isActive: true,
						isArchived: true,
						userId: true,
						isOnline: true,
						isAway: true,
						isPlaceholder: true,
						placeholderEmail: true,
						user: {
							id: true,
							firstName: true,
							lastName: true,
							email: true,
							imageUrl: true
						}
					},
					relations: { user: true }
				});

				// Organization Project ID
				if (organizationProjectId) {
					query.leftJoin('employee.projects', 'projects');
					query.andWhere('projects.organizationProjectId = :organizationProjectId', {
						organizationProjectId
					});
				}

				// Organization Team ID
				if (organizationTeamId) {
					query.leftJoin('employee.teams', 'teams');
					query.andWhere('teams.organizationTeamId = :organizationTeamId', { organizationTeamId });
				}

				// A caller's colleagues. An empty list matches no one, and is never read as "no filter".
				if (employeeIds) {
					query.andWhere(p(`"${query.alias}"."id" IN (:...employeeIds)`), {
						employeeIds: employeeIds.length ? employeeIds : [NO_ACCESSIBLE_EMPLOYEE_ID]
					});
				}

				// Apply filter conditions using TypeORM SelectQueryBuilder
				query.andWhere(
					new Brackets((web: WhereExpressionBuilder) => {
						// Filter by tenant ID, organization ID, isActive, and isArchived
						web.andWhere(p(`"${query.alias}"."tenantId" = :tenantId`), { tenantId });
						web.andWhere(p(`"${query.alias}"."organizationId" = :organizationId`), { organizationId });
						web.andWhere(p(`"${query.alias}"."isActive" = :isActive`), { isActive: true });
						web.andWhere(p(`"${query.alias}"."isArchived" = :isArchived`), { isArchived: false });

						// Additional conditions for user isActive and isArchived
						web.andWhere(p(`"user"."isActive" = :isActive`), { isActive: true });
						web.andWhere(p(`"user"."isArchived" = :isArchived`), { isArchived: false });
					})
				);

				const [items, total] = await query.getManyAndCount();
				return { items, total };

			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
	}

	/**
	 * The employees, among the given ones, who still work in the organization: active and not archived. End Work
	 * sets both flags (`EmployeeSubscriber`); a deleted employee is not found. The member lists leave the others
	 * out, and the member edits keep their memberships (`former-employees.ts`).
	 *
	 * @param employeeIds - The employees to look up; empty values are ignored.
	 * @returns The IDs of the working employees.
	 */
	async findWorkingEmployeeIds(employeeIds: ID[]): Promise<Set<ID>> {
		const ids = [...new Set((employeeIds ?? []).filter(Boolean))];
		if (!ids.length) {
			return new Set();
		}

		const employees = await this.find({
			where: { id: In(ids), isActive: true, isArchived: false }
		});
		return new Set(employees.map(({ id }) => id));
	}

	/**
	 * Retrieves a list of active, non-archived employees based on provided employee IDs,
	 * organization ID, and tenant ID.
	 *
	 * @param {ID[]} employeeIds - Array of employee IDs to search for. Defaults to an empty array if not provided.
	 * @param {ID} organizationId - The ID of the organization to filter employees.
	 * @param {ID} tenantId - The ID of the tenant to filter employees.
	 * @returns {Promise<IEmployee[]>} - Promise resolving with an array of matching `IEmployee` objects.
	 *
	 * @throws {Error} - Throws an error if the retrieval process fails.
	 */
	async findActiveEmployeesByEmployeeIds(
		employeeIds: ID[] = [],
		organizationId: ID,
		tenantId: ID
	): Promise<IEmployee[]> {
		try {
			// Filter out any invalid values from the employee IDs array
			const filteredIds = employeeIds.filter(Boolean);

			// Fetch employees using filtered IDs, organizationId, and tenantId
			return await this.find({
				where: {
					id: In(filteredIds),
					organizationId,
					tenantId,
					isActive: true,
					isArchived: false
				}
			});
		} catch (error) {
			throw new Error(`Failed to retrieve employees: ${error}`);
		}
	}

	/**
	 * Finds employees based on an array of user IDs.
	 *
	 * @param userIds An array of user IDs.
	 * @param tenantId The ID of the tenant to filter employees.
	 * @returns A promise resolving to an array of employees.
	 */
	async findEmployeesByUserIds(userIds: ID[], tenantId: ID): Promise<IEmployee[]> {
		try {
			// Define the options for the query
			const options: FindManyOptions<Employee> = {
				// Construct the base where clause for querying employees by user IDs
				where: {
					userId: In(userIds), // Find employees with matching user IDs
					tenantId // Find employees in the same tenant
				}
			};

			// Use base class find which handles both ORMs and tenant scoping
			return await this.find(options);
		} catch (error) {
			console.error(`Error finding employees by user IDs: ${error.message}`);
			return []; // Return an empty array if an error occurs
		}
	}

	/**
	 * Finds the employeeId associated with a given userId.
	 *
	 * @param userId The ID of the user.
	 * @param organizationId Optional organization ID. If not provided, uses the current organization from request context.
	 * @returns The employeeId or null if not found or in case of an error.
	 */
	async findEmployeeIdByUserId(userId: ID, organizationId?: ID): Promise<string | null> {
		try {
			const tenantId = RequestContext.currentTenantId();
			const orgId = organizationId || RequestContext.currentOrganizationId();

			// Construct the where clause based on whether tenantId/organizationId is available
			const whereClause = {
				userId,
				isActive: true,
				isArchived: false,
				...(tenantId && { tenantId }),
				...(orgId && { organizationId: orgId })
			};

			// Use base class method which handles both ORMs and tenant scoping
			const employee = await this.findOneByWhereOptions(whereClause);
			return employee ? employee.id : null;
		} catch (error) {
			console.error(`Error finding employee by userId: ${error.message}`);
			return null;
		}
	}

	/**
	 * Finds an employee by user ID.
	 *
	 * @param userId The ID of the user to find.
	 * @param organizationId Optional organization ID. If not provided, uses the current organization from request context.
	 * @param options Optional FindOneOptions.
	 * @returns A Promise resolving to the employee if found, otherwise null.
	 */
	async findOneByUserId(
		userId: ID,
		organizationId?: ID,
		options?: FindOneOptions<Employee>
	): Promise<IEmployee | null> {
		try {
			const tenantId = RequestContext.currentTenantId();
			const orgId = organizationId || RequestContext.currentOrganizationId();

			// Define the base where clause
			const whereClause = {
				userId,
				isActive: true,
				isArchived: false,
				...(tenantId && { tenantId }),
				...(orgId && { organizationId: orgId })
			};

			// Merge the existing where conditions in options, if any
			const queryOptions: FindOneOptions<Employee> = {
				...options,
				where: {
					...whereClause,
					...(options?.where || {}) // Merge with existing where options if present
				}
			};

			// Use base class method which handles both ORMs and tenant scoping
			return await this.findOneByOptions(queryOptions);
		} catch (error) {
			console.error(`Error finding employee by userId: ${error.message}`);
			return null;
		}
	}

	/**
	 * Retrieves all active employees with their associated user and organization details.
	 * @returns A Promise that resolves to an array of active employees.
	 */
	public async findAllActive(): Promise<IEmployee[]> {
		try {
			return await super.find({
				where: { isActive: true, isArchived: false },
				relations: { user: true, organization: true }
			});
		} catch (error) {
			// Handle any potential errors, log, and optionally rethrow or return a default value.
			console.error('Error occurred while fetching active employees:', error);
			return [];
		}
	}

	/**
	 * Find the employees working in the organization for a particular date range.
	 * An employee is considered to be 'working' if:
	 * 1. The startedWorkOn date is (not null and) less than the last day forMonth
	 * 2. The endWork date is either null or greater than the first day forMonth
	 * @param organizationId
	 * @param forRange
	 * @param withUser
	 * @param humansOnly - Leave agent employees (`kind = 'agent'`) out. The statistics and split-expense reads
	 * pass `true`: an agent earns no income, books no expense and takes no share of a split expense. The
	 * pickers and selectors that read this list keep the default, which INCLUDES agents: an agent employee has
	 * no organization membership of its user (it never signs in) and no employment start date unless one was
	 * set, so for an agent those two conditions are not required — it is listed so it can be assigned.
	 * People are filtered exactly as before.
	 * @returns
	 */
	async findWorkingEmployees(
		organizationId: ID,
		forRange: IDateRangePicker | any,
		withUser: boolean = false,
		humansOnly = false
	): Promise<IPagination<IEmployee>> {
		try {
			switch (this.ormType) {
				case MultiORMEnum.MikroORM:
					const tenantId = RequestContext.currentTenantId();
					const mWhere: any = {
						tenantId,
						organizationId,
						isActive: true,
						isArchived: false,
						user: { isActive: true, isArchived: false }
					};

					if (humansOnly) {
						mWhere.kind = EmployeeKindEnum.HUMAN;
					}

					// Date range filters
					if (isNotEmpty(forRange) && forRange.startDate && forRange.endDate) {
						const { start: startDate, end: endDate } = getDateRangeFormat(
							moment.utc(forRange.startDate),
							moment.utc(forRange.endDate)
						);
						if (humansOnly) {
							mWhere.startedWorkOn = { $lte: endDate };
						} else {
							// An agent with no employment start date is working (see the method's documentation)
							mWhere.$and = [
								{
									$or: [
										{ startedWorkOn: { $lte: endDate } },
										{ kind: EmployeeKindEnum.AGENT, startedWorkOn: null }
									]
								}
							];
						}
						mWhere.$or = [{ endWork: null }, { endWork: { $gte: startDate } }];
					}

					// Permission check
					if (
						!RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE) &&
						!RequestContext.hasPermission(PermissionsEnum.SELECT_EMPLOYEE)
					) {
						mWhere.id = RequestContext.currentEmployeeId();
					}

					const [mItems, mTotal] = await this.mikroOrmRepository.findAndCount(mWhere, {
						populate: withUser ? (['user'] as any[]) : ([] as any[])
					});
					return { items: mItems.map((item) => this.serialize(item)), total: mTotal };

				case MultiORMEnum.TypeORM:
					const query = this.typeOrmEmployeeRepository.createQueryBuilder(this.tableName);
					query.innerJoin(`${query.alias}.user`, 'user');
					// A person needs an organization membership of its user; an agent (which never signs in) has
					// none, so it is not required for one unless the read is for people only.
					if (humansOnly) {
						query.innerJoin(`user.organizations`, 'organizations');
					} else {
						query.leftJoin(`user.organizations`, 'organizations');
					}
					query.setFindOptions({
						select: {
							id: true,
							isActive: true,
							short_description: true,
							description: true,
							averageIncome: true,
							averageExpenses: true,
							averageBonus: true,
							startedWorkOn: true,
							isTrackingEnabled: true,
							billRateCurrency: true,
							billRateValue: true,
							minimumBillingRate: true,
							userId: true,
							isAway: true,
							isOnline: true,
							isPlaceholder: true,
							placeholderEmail: true,
							user: {
								id: true,
								firstName: true,
								lastName: true,
								email: true,
								imageUrl: true,
								timeZone: true,
								timeFormat: true
							}
						},
						relations: {
							...(withUser ? { user: true } : {})
						}
					});
					// Set up the where clause using the provided filter function
					query.where((qb: SelectQueryBuilder<Employee>) => {
						this.getFilterQuery(qb, organizationId, forRange, humansOnly, !humansOnly);
					});
					if (!humansOnly) {
						query.andWhere(
							new Brackets((web: WhereExpressionBuilder) => {
								web.where(p(`"organizations"."id" IS NOT NULL`));
								web.orWhere(p(`"${query.alias}"."kind" = :agentKind`), {
									agentKind: EmployeeKindEnum.AGENT
								});
							})
						);
					}
					const [items, total] = await query.getManyAndCount();
					return { items, total };

				default:
					throw new Error(`Not implemented for ${this.ormType}`);
			}
		} catch (error) {
			console.log('Error while getting working employees: %s', error);
		}
	}

	/**
	 * Find the counts of employees working in the organization for a particular date range.
	 * An employee is considered to be 'working' if:
	 * 1. The startedWorkOn date is (not null and) less than the last day forMonth
	 * 2. The endWork date is either null or greater than the first day forMonth
	 *
	 * Counted as {@link findWorkingEmployees} lists them by default (the pickers' read, which this count sizes): an
	 * agent employee needs no organization membership of its user and, in a range, no start date (review F70).
	 * People are counted exactly as before.
	 * @param organizationId
	 * @param forRange
	 * @returns
	 */
	async findWorkingEmployeesCount(
		organizationId: string,
		forRange: IDateRangePicker | any
	): Promise<{ total: number }> {
		try {
			switch (this.ormType) {
				case MultiORMEnum.MikroORM:
					const mTenantId = RequestContext.currentTenantId();
					const mWhere: any = {
						tenantId: mTenantId,
						organizationId,
						isActive: true,
						isArchived: false,
						user: { isActive: true, isArchived: false }
					};

					if (isNotEmpty(forRange) && forRange.startDate && forRange.endDate) {
						const { start: startDate, end: endDate } = getDateRangeFormat(
							moment.utc(forRange.startDate),
							moment.utc(forRange.endDate)
						);
						// An agent with no employment start date is working, as in the list (review F70).
						mWhere.$and = [
							{
								$or: [
									{ startedWorkOn: { $lte: endDate } },
									{ kind: EmployeeKindEnum.AGENT, startedWorkOn: null }
								]
							}
						];
						mWhere.$or = [{ endWork: null }, { endWork: { $gte: startDate } }];
					}

					if (
						!RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE) &&
						!RequestContext.hasPermission(PermissionsEnum.SELECT_EMPLOYEE)
					) {
						mWhere.id = RequestContext.currentEmployeeId();
					}

					const mTotal = await this.mikroOrmRepository.count(mWhere);
					return { total: mTotal };

				case MultiORMEnum.TypeORM:
					const query = this.typeOrmEmployeeRepository.createQueryBuilder(this.tableName);
					query.innerJoin(`${query.alias}.user`, 'user');
					// As the list: a person needs an organization membership of its user, an agent (which never
					// signs in) has none (review F70).
					query.leftJoin(`user.organizations`, 'organizations');

					// Set up the where clause using the provided filter function
					query.where((qb: SelectQueryBuilder<Employee>) => {
						this.getFilterQuery(qb, organizationId, forRange, false, true);
					});
					query.andWhere(
						new Brackets((web: WhereExpressionBuilder) => {
							web.where(p(`"organizations"."id" IS NOT NULL`));
							web.orWhere(p(`"${query.alias}"."kind" = :agentKind`), {
								agentKind: EmployeeKindEnum.AGENT
							});
						})
					);

					const total = await query.getCount();
					return { total };

				default:
					throw new Error(`Not implemented for ${this.ormType}`);
			}
		} catch (error) {
			console.log('Error while getting working employee counts: %s', error);
		}
	}

	/**
	 * Adds a filter to the TypeORM SelectQueryBuilder for the Employee entity based on specified conditions.
	 *
	 * @param qb - The TypeORM SelectQueryBuilder for the Employee entity.
	 * @param organizationId - The organization ID to filter by.
	 * @param forRange - An object representing a date range (IDateRangePicker) or any other type.
	 * @param humansOnly - Leave agent employees (`kind = 'agent'`) out.
	 * @param agentsWithoutStartWork - Count an agent employee with no employment start date as working in the
	 * range (the pickers' read, see {@link findWorkingEmployees}).
	 */
	getFilterQuery(
		qb: SelectQueryBuilder<Employee>,
		organizationId: string,
		forRange: IDateRangePicker | any,
		humansOnly = false,
		agentsWithoutStartWork = false
	) {
		// Retrieve the current tenant ID from the RequestContext
		const tenantId = RequestContext.currentTenantId();

		// Apply filter conditions using TypeORM SelectQueryBuilder
		qb.andWhere(
			new Brackets((web: WhereExpressionBuilder) => {
				// Filter by tenant ID, organization ID, isActive, and isArchived
				web.andWhere(p(`"${qb.alias}"."tenantId" = :tenantId`), { tenantId });
				web.andWhere(p(`"${qb.alias}"."organizationId" = :organizationId`), { organizationId });
				web.andWhere(p(`"${qb.alias}"."isActive" = :isActive`), { isActive: true });
				web.andWhere(p(`"${qb.alias}"."isArchived" = :isArchived`), { isArchived: false });

				// Additional conditions for user isActive and isArchived
				web.andWhere(p(`"user"."isActive" = :isActive`), { isActive: true });
				web.andWhere(p(`"user"."isArchived" = :isArchived`), { isArchived: false });

				if (humansOnly) {
					web.andWhere(p(`"${qb.alias}"."kind" = :humanKind`), { humanKind: EmployeeKindEnum.HUMAN });
				}
			})
		);

		// Check for date range conditions
		if (isNotEmpty(forRange)) {
			if (forRange.startDate && forRange.endDate) {
				const { start: startDate, end: endDate } = getDateRangeFormat(
					moment.utc(forRange.startDate),
					moment.utc(forRange.endDate)
				);

				// Filter by startedWorkOn condition
				qb.andWhere(
					new Brackets((web: WhereExpressionBuilder) => {
						web.andWhere(p(`"${qb.alias}"."startedWorkOn" <= :startedWorkOn`), {
							startedWorkOn: endDate
						});
						if (agentsWithoutStartWork) {
							web.orWhere(
								p(`("${qb.alias}"."kind" = :agentKind AND "${qb.alias}"."startedWorkOn" IS NULL)`),
								{ agentKind: EmployeeKindEnum.AGENT }
							);
						}
					})
				);

				// Filter by endWork condition (NULL or >= startDate)
				qb.andWhere(
					new Brackets((web: WhereExpressionBuilder) => {
						web.where(p(`"${qb.alias}"."endWork" IS NULL`));
						web.orWhere(p(`"${qb.alias}"."endWork" >= :endWork`), {
							endWork: startDate
						});
					})
				);
			}
		}

		// Check for permission CHANGE_SELECTED_EMPLOYEE
		if (
			!RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE) &&
			!RequestContext.hasPermission(PermissionsEnum.SELECT_EMPLOYEE)
		) {
			// Filter by current employee ID if the permission is not present
			const employeeId = RequestContext.currentEmployeeId();
			qb.andWhere(p(`"${qb.alias}"."id" = :employeeId`), { employeeId });
		}
	}

	/**
	 * Get all employees using pagination
	 *
	 * @param options Pagination options
	 * @returns Promise containing paginated employees and total count
	 */
	public async pagination(options: BaseQueryDTO<any>): Promise<IPagination<IEmployee>> {
		// Builds its own query, so the check in the CRUD read methods never runs: assert the
		// sensitive-relation table on the client-supplied relations before anything is loaded.
		this.assertRelationsPermitted(options);

		try {
			// Retrieve the current tenant ID from the RequestContext
			const tenantId = RequestContext.currentTenantId();

			// Default the page size before deriving the offset: a `skip` sent without `take` gave a NaN offset
			const { limit, offset } = resolveRequestedPage({ take: options?.take || 10, skip: options?.skip }) ?? {
				limit: 10,
				offset: 0
			};

			switch (this.ormType) {
				case MultiORMEnum.MikroORM:
					const { where: mWhere } = options;
					const mFilter: any = {
						tenantId,
						...(isNotEmpty(mWhere?.organizationId) ? { organizationId: mWhere.organizationId } : {}),
						...mikroOrmOrganizationBoundary()
					};

					// Apply boolean field filters
					const fields = ['isActive', 'isArchived', 'isTrackingEnabled', 'allowScreenshotCapture'];
					if (isNotEmpty(mWhere)) {
						fields.forEach((key: string) => {
							if (key in mWhere) {
								mFilter[key] = mWhere[key];
							}
						});

						// People or agents (`kind`), when the caller names a valid kind
						if (isEmployeeKind(mWhere.kind)) {
							mFilter.kind = mWhere.kind;
						}

						// Apply tag filter
						if (isNotEmpty(mWhere.tags)) {
							mFilter.tags = { id: { $in: mWhere.tags } };
						}

						// Apply user name/email search
						if (isNotEmpty(mWhere.user)) {
							const userOr: any[] = [];
							if (isNotEmpty(mWhere.user.name)) {
								const keywords: string[] = splitKeywords(mWhere.user.name);
								keywords.forEach((keyword: string) => {
									userOr.push(
										{ user: { firstName: mikroOrmContains(keyword) } },
										{ user: { lastName: mikroOrmContains(keyword) } }
									);
								});
							}
							if (isNotEmpty(mWhere.user.email)) {
								const keywords: string[] = splitKeywords(mWhere.user.email);
								keywords.forEach((keyword: string) => {
									userOr.push({ user: { email: mikroOrmContains(keyword) } });
								});
							}
							if (userOr.length > 0) {
								mFilter.$or = userOr;
							}
						}
					}

					const [mItems, mTotal] = await this.mikroOrmRepository.findAndCount(mFilter, {
						...(options.relations ? { populate: flatten(options.relations) as any[] } : {}),
						// An empty order (nothing valid requested) leaves the query unsorted, as before
						orderBy: parseSortOrder(options.order, SORTABLE_COLUMNS),
						// "Include deleted": turn off the soft-delete filter, as `withDeleted` does in the TypeORM branch
						...(options.withDeleted ? { filters: { [SOFT_DELETABLE_FILTER]: false } } : {}),
						offset,
						limit
					});
					return { items: mItems.map((item) => this.serialize(item)), total: mTotal };

				case MultiORMEnum.TypeORM:
					// Create a query builder for the Employee entity
					const query = this.typeOrmRepository.createQueryBuilder(this.tableName);

					// Tables joins with relations
					query.leftJoin(`${query.alias}.user`, 'user');
					query.leftJoin(`${query.alias}.tags`, 'tags');

					// Set pagination options and selected table properties/fields
					query.setFindOptions({
						skip: offset,
						take: limit,
						order: parseSortOrder(options?.order, SORTABLE_COLUMNS),
						select: {
							// Selected fields for the Employee entity
							id: true,
							short_description: true,
							description: true,
							averageIncome: true,
							averageExpenses: true,
							averageBonus: true,
							startedWorkOn: true,
							endWork: true,
							isTrackingEnabled: true,
							deletedAt: true,
							allowScreenshotCapture: true,
							allowManualTime: true,
							allowModifyTime: true,
							allowDeleteTime: true,
							trackKeyboardMouseActivity: true,
							trackAllDisplays: true,
							allowAgentAppExit: true,
							allowLogoutFromAgentApp: true,
							isActive: true,
							isArchived: true,
							isAway: true,
							isOnline: true,
							kind: true,
							isPlaceholder: true,
							placeholderEmail: true
						},
						...(options && options.relations
							? { relations: parseFindOptionsRelations(options.relations) }
							: {}),
						...(options && 'withDeleted' in options ? { withDeleted: options.withDeleted } : {}) // Include soft-deleted parent entities
					});

					// Build WHERE clause using QueryBuilder
					query.where((qb: SelectQueryBuilder<Employee>) => {
						const { where } = options;
						// Apply conditions related to the current tenant and organization ID
						qb.andWhere(
							new Brackets((web: WhereExpressionBuilder) => {
								web.andWhere(p(`"${qb.alias}"."tenantId" = :tenantId`), { tenantId });
								andWithinOrganizationBoundary(web, qb.alias);

								if (isNotEmpty(where?.organizationId)) {
									const organizationId = where.organizationId;
									web.andWhere(p(`"${qb.alias}"."organizationId" = :organizationId`), {
										organizationId
									});
								}
							})
						);
						// Additional conditions based on the provided 'where' object
						if (isNotEmpty(where)) {
							// Apply conditions for specific fields in the Employee entity
							qb.andWhere(
								new Brackets((web: WhereExpressionBuilder) => {
									const fields = [
										'isActive',
										'isArchived',
										'isTrackingEnabled',
										'allowScreenshotCapture'
									];
									fields.forEach((key: string) => {
										if (key in where) {
											web.andWhere(p(`${qb.alias}.${key} = :${key}`), { [key]: where[key] });
										}
									});

									// People or agents (`kind`), when the caller names a valid kind
									if (isEmployeeKind(where.kind)) {
										web.andWhere(p(`"${qb.alias}"."kind" = :kind`), { kind: where.kind });
									}
								})
							);

							// Apply conditions related to tags
							qb.andWhere(
								new Brackets((web: WhereExpressionBuilder) => {
									if (isNotEmpty(where.tags)) {
										web.andWhere(p('tags.id IN (:...tags)'), { tags: where.tags });
									}
								})
							);

							// Apply conditions related to the user property in the 'where' object
							qb.andWhere(
								new Brackets((web: WhereExpressionBuilder) => {
									const { user } = where;
									if (isNotEmpty(user)) {
										if (isNotEmpty(user.name)) {
											const keywords: string[] = splitKeywords(user.name);
											keywords.forEach((keyword: string, index: number) => {
												web.orWhere(
													p(`LOWER("user"."firstName") like LOWER(:first_name_${index})`),
													{
														[`first_name_${index}`]: `%${keyword}%`
													}
												);
												web.orWhere(
													p(`LOWER("user"."lastName") like LOWER(:last_name_${index})`),
													{
														[`last_name_${index}`]: `%${keyword}%`
													}
												);
											});
										}
										if (isNotEmpty(user.email)) {
											const keywords: string[] = splitKeywords(user.email);
											keywords.forEach((keyword: string, index: number) => {
												web.orWhere(p(`LOWER("user"."email") like LOWER(:email_${index})`), {
													[`email_${index}`]: `%${keyword}%`
												});
											});
										}
									}
								})
							);
						}
					});

					// Execute the query and retrieve paginated items and total count
					const [items, total] = await query.getManyAndCount();
					return { items, total };

				default:
					throw new Error(`Not implemented for ${this.ormType}`);
			}
		} catch (error) {
			throw new BadRequestException(error);
		}
	}

	/**
	 * Refuses the employee record of a Super Admin to a caller who may not remove their account or membership either:
	 * the record holds the person's time, rates and projects.
	 */
	private async assertMayRemoveEmployee(employeeId: ID): Promise<void> {
		if (!isCallerKeptFromSuperAdmins()) {
			return;
		}
		let employee: Employee;
		try {
			employee = await this.findOneByIdString(employeeId, {
				relations: { user: { role: true } },
				withDeleted: true
			});
		} catch (error) {
			// An employee that is not stored is left to the write, which answers it as before
			if (error instanceof NotFoundException) {
				return;
			}
			throw error;
		}
		assertNotAnotherSuperAdmin(
			employee.user,
			'Only a Super Admin can remove or restore the employee record of a Super Admin.'
		);
	}

	/** Deletes an employee record, see {@link assertMayRemoveEmployee}. */
	public override async delete(
		criteria: string | FindOptionsWhere<Employee>,
		options?: LegacyFindOneOptions<Employee>
	): Promise<DeleteResult> {
		// Criteria come from code, never from a route
		if (typeof criteria === 'string') {
			await this.assertMayRemoveEmployee(criteria);
		}
		return await super.delete(criteria, options);
	}

	/**
	 * Softly delete an employee by ID, with organization and tenant constraints.
	 *
	 * @param employeeId - ID of the employee to delete.
	 * @param params - Contains organizationId and possibly other per-tenant information.
	 * @returns - UpdateResult or DeleteResult depending on the ORM type.
	 */
	async softRemovedById(employeeId: ID, params: IBasePerTenantAndOrganizationEntityModel): Promise<Employee> {
		await this.assertMayRemoveEmployee(employeeId);
		try {
			// Obtain the organization ID from the provided parameters
			const organizationId = params.organizationId;

			// Obtain tenant ID from the current request context
			const tenantId = RequestContext.currentTenantId() || params.tenantId;

			// Perform the soft delete operation
			const employee = await super.softRemove(employeeId, {
				where: { organizationId, tenantId },
				relations: { user: { organizations: true }, teams: true }
			});
			// A deleted employee no longer counts in the members of their projects
			await this.recountMembersOfProjects(employeeId);
			return employee;
		} catch (error) {
			console.error('Error during soft delete for employee', error);
			throw new BadRequestException(error.message || 'Soft delete failed');
		}
	}

	/**
	 * Restores a soft-deleted employee by ID.
	 *
	 * This method restores an employee who was previously soft-deleted. It uses the organization ID
	 * and tenant ID to ensure that the correct employee is restored.
	 *
	 * @param employeeId The ID of the employee to restore.
	 * @param params Additional context parameters, including organization ID and tenant ID.
	 * @returns The restored Employee entity.
	 * @throws BadRequestException if the employee cannot be restored or if an error occurs.
	 */
	async softRecoverById(employeeId: ID, params: IBasePerTenantAndOrganizationEntityModel): Promise<Employee> {
		await this.assertMayRemoveEmployee(employeeId);
		try {
			// Obtain the organization ID from the provided parameters
			const organizationId = params.organizationId;

			// Obtain the tenant ID from the current request context or the provided options
			const tenantId = RequestContext.currentTenantId() || params.tenantId;

			// Perform the soft recovery operation using the ID, organization ID, and tenant ID
			const employee = await super.softRecover(employeeId, {
				where: { organizationId, tenantId },
				relations: { user: { organizations: true }, teams: true },
				withDeleted: true
			});
			// A recovered employee who still works counts in the members of their projects again
			await this.recountMembersOfProjects(employeeId);
			return employee;
		} catch (error) {
			console.error('Error during soft recovery operation for employee:', error);
			// Throw a BadRequestException if any error occurs during soft recovery
			throw new BadRequestException(error.message || 'Failed to recover soft-deleted employee');
		}
	}

	/**
	 * Recounts `membersCount` of the employee's projects after a soft delete or its recovery, which change whether
	 * the employee counts there but run no update hook (`EmployeeSubscriber` recounts for the writes that do). A
	 * failure is logged and does not undo the write: the count is derived, and the next save of the project
	 * recounts it.
	 *
	 * @param employeeId - The employee deleted or recovered.
	 */
	private async recountMembersOfProjects(employeeId: ID): Promise<void> {
		try {
			const em =
				this.ormType === MultiORMEnum.MikroORM
					? this.mikroOrmRepository.getEntityManager()
					: this.typeOrmRepository.manager;
			await recountMembersOfEmployeeProjects(em, employeeId);
		} catch (error) {
			console.error('EmployeeService: could not recount the members of the employee’s projects', error);
		}
	}

	/**
	 * An employee's pay rate, for the employee themself or a holder of ORG_EMPLOYEES_EDIT. It is salary data: no
	 * teammate, manager by role or generic read gets it.
	 *
	 * @throws ForbiddenException for anyone else.
	 * @throws NotFoundException when the employee is not one of the organization.
	 */
	async findPayRate(employeeId: ID, organizationId: ID): Promise<IEmployeePayRate> {
		const manager = this.typeOrmRepository.manager;
		await assertCurrentUserBelongsToOrganization(manager, organizationId);

		const mayRead = mayReadPayRateOf(employeeId);
		if (!mayRead) {
			throw new ForbiddenException('Only the employee and the organization rate editors read a pay rate.');
		}

		const tenantId = RequestContext.currentTenantId();
		const [stored] = await findStoredPayRates(manager, [employeeId], tenantId, organizationId);
		if (!stored) {
			throw new NotFoundException('Employee not found.');
		}
		const organization = await manager.findOne(Organization, {
			where: { id: organizationId, tenantId },
			select: { id: true, currency: true }
		});
		const currency = stored.payRateCurrency || organization?.currency;
		return {
			employeeId,
			payRateValue: toPayRateNumber(stored.payRateValue),
			payRateCurrency: stored.payRateCurrency,
			currency: currency ?? null
		};
	}

	/**
	 * Refuses an edit of one's own employee record that would change one's own pay rate without CHANGE_OWN_RATES, which
	 * SUPER_ADMIN and ADMIN hold by default. Someone else's pay rate needs ORG_EMPLOYEES_EDIT, which the edit route
	 * requires. Sending the stored value again passes.
	 *
	 * @throws ForbiddenException when the pay rate would change.
	 */
	async assertOwnPayRateUnchanged(employeeId: ID, input: IEmployeeUpdateInput): Promise<void> {
		const isOwnRecord = isSameId(callerEmployeeId(), employeeId);
		if (!isOwnRecord) {
			return;
		}
		const changesOwnRates = RequestContext.hasPermission(PermissionsEnum.CHANGE_OWN_RATES);
		if (changesOwnRates) {
			return;
		}
		const sendsPayRate = input.payRateValue !== undefined || input.payRateCurrency !== undefined;
		if (!sendsPayRate) {
			return;
		}
		const tenantId = RequestContext.currentTenantId();
		const [stored] = await findStoredPayRates(this.typeOrmRepository.manager, [employeeId], tenantId);
		if (changesPayRate(stored, input)) {
			throw new ForbiddenException(
				'You cannot change your own pay rate. Send a rate change request to an admin instead.'
			);
		}
	}

	/**
	 * Refuses to re-price the time of an employee whose rates the caller may not change: one's own time needs
	 * CHANGE_OWN_RATES, as changing one's own rates does, and anyone else's needs ORG_EMPLOYEES_EDIT. A member who keeps
	 * their rate could otherwise give their past time the rate they have now.
	 *
	 * @throws ForbiddenException for any other caller.
	 */
	assertMayRepriceTimeOf(employeeId: ID): void {
		const isOwnRecord = isSameId(callerEmployeeId(), employeeId);
		let requiredPermission = PermissionsEnum.ORG_EMPLOYEES_EDIT;
		if (isOwnRecord) {
			requiredPermission = PermissionsEnum.CHANGE_OWN_RATES;
		}
		const mayReprice = RequestContext.hasPermission(requiredPermission);
		if (!mayReprice) {
			throw new ForbiddenException(
				'You cannot apply a rate to time already tracked: only someone who may change these rates can.'
			);
		}
	}

	/**
	 * Gives the employee's time logs the billing or pay rate the update sent (see time-log-repricing.ts): with a day,
	 * the ones started on or after it. Without one, all of them, as before time logs stored their rates, when the update
	 * sends a rate, unless the organization's time logs keep their rates: then past time keeps its price. Only the logs
	 * whose stored rate differs are written, so the same update sent again completes a re-pricing that failed.
	 *
	 * @param employeeId - The employee the update changed.
	 * @param changes - The update as it was written.
	 * @param from - The day the new rates price time from, if the update named one.
	 * @returns How many time logs took the new rates, or undefined when none was re-priced.
	 */
	async repriceTimeFrom(
		employeeId: ID,
		changes: IEmployeeUpdateInput,
		from: Date | string | undefined
	): Promise<number | undefined> {
		const sent = ratesSentBy(changes);
		if (!from && !sendsRates(sent)) {
			return undefined;
		}
		const tenantId = RequestContext.currentTenantId();
		const employee = await this.typeOrmRepository.findOne({
			where: { id: employeeId, tenantId },
			select: { id: true, organizationId: true }
		});
		if (!employee) {
			throw new NotFoundException('Employee not found.');
		}
		const manager = this.typeOrmRepository.manager;
		const organization = { tenantId, organizationId: employee.organizationId };
		if (!from) {
			const keepsTheirRates = await keepsTimeLogRates(manager, organization);
			if (keepsTheirRates) {
				return undefined;
			}
		}
		const time = { ...organization, from: from ? new Date(from) : null };
		return await repriceMemberTime(manager, time, employeeId, sent);
	}
}

/** The rates an update sends: the billing and pay rates and their currencies it names, the others left out. */
function ratesSentBy(changes: IEmployeeUpdateInput): MemberRatesSent {
	return {
		billRateValue: changes.billRateValue,
		billRateCurrency: changes.billRateCurrency,
		payRateValue: changes.payRateValue,
		payRateCurrency: changes.payRateCurrency
	};
}

/** Whether an update sends any rate or rate currency. */
function sendsRates(sent: MemberRatesSent): boolean {
	return Object.values(sent).some((value) => value !== undefined);
}

function toPayRateNumber(rate: number | string | null): number | null {
	if (rate === null) {
		return null;
	}
	return Number(rate);
}
