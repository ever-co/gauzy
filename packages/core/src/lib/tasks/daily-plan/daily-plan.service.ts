import {
	BadRequestException,
	ForbiddenException,
	HttpException,
	HttpStatus,
	Injectable,
	NotFoundException
} from '@nestjs/common';
import { DeleteResult, FindOptionsRelations, FindOptionsWhere, In, SelectQueryBuilder, UpdateResult } from 'typeorm';
import { isUUID } from 'class-validator';
import { chunk, memoize, uniq } from 'lodash';
import * as moment from 'moment';
import {
	ID,
	IDailyPlan,
	IDailyPlanCreateInput,
	IDailyPlansTasksUpdateInput,
	IDailyPlanTasksUpdateInput,
	IDailyPlanUpdateInput,
	IPagination,
	PermissionsEnum
} from '@gauzy/contracts';
import { isNotEmpty } from '@gauzy/utils';
import { prepareSQLQuery as p } from '../../database/database.helper';
import { BaseQueryDTO, TenantAwareCrudService } from '../../core/crud';
import { RequestContext } from '../../core/context/request-context';
import { LegacyFindOneOptions, MultiORMEnum, parseFindOptionsRelations, resolveRequestedPage } from '../../core/utils';
import { EmployeeService } from '../../employee/employee.service';
import { ManagedEmployeeService } from '../../employee/managed-employee.service';
import { setLoadedEmployeesFullName } from '../../employee/employee-full-name';
import { TaskService } from '../task.service';
import { DailyPlan } from './daily-plan.entity';
import { storedDayStart, storedPlanDay } from './daily-plan-stored-day';
import { dayIfTodaySomewhere } from './daily-plan-caller-day';
import { holdersOfDailyPlans } from './loaded-daily-plans';
import { MikroOrmDailyPlanRepository } from './repository/mikro-orm-daily-plan.repository';
import { TypeOrmDailyPlanRepository } from './repository/type-orm-daily-plan.repository';
import { assertCallerColumnsAllowed } from '../../core/util/caller-restricted-columns.helper';

/** How many plans are looked up at once: each id takes a parameter of the query, and SQLite bounds those. */
const PLANS_PER_LOOKUP = 500;

/** What tells who may read a plan. */
type PlanOwnership = Pick<DailyPlan, 'id' | 'employeeId' | 'organizationTeamId' | 'organizationId'>;

const hasTask = (plan: IDailyPlan, taskId: ID): boolean => plan.tasks.some((task) => task.id === taskId);

/**
 * The first plan day a bulk task removal changes, as `YYYY-MM-DD`. The caller may send its current day. A value that
 * is not a valid day that is today somewhere is ignored, and the UTC date stays the cutoff, as for a caller that
 * sends nothing.
 */
const removalCutoffDay = (callerToday: unknown): string => {
	const callerDay = dayIfTodaySomewhere(callerToday);
	if (callerDay) {
		return callerDay;
	}

	return moment.utc().format('YYYY-MM-DD');
};

@Injectable()
export class DailyPlanService extends TenantAwareCrudService<DailyPlan> {
	constructor(
		protected readonly typeOrmDailyPlanRepository: TypeOrmDailyPlanRepository,
		protected readonly mikroOrmDailyPlanRepository: MikroOrmDailyPlanRepository,
		private readonly _employeeService: EmployeeService,
		private readonly _taskService: TaskService,
		private readonly _managedEmployeeService: ManagedEmployeeService
	) {
		super(typeOrmDailyPlanRepository, mikroOrmDailyPlanRepository);
	}

	/**
	 * How the relations of a plan list are loaded under TypeORM.
	 *
	 * Joined onto the plan rows (TypeORM's default), the relations the Teams app asks for on every list
	 * (`employee.user`, `tasks.members.user`) multiply each plan by its tasks and each task by its members,
	 * and a relation the query already joins for its own conditions (`tasks`) is joined a second time: on
	 * production `GET /daily-plan/me` answered 49 plans as 2,033 joined rows, which the API then hydrated on
	 * the event loop (1,348 calls at 1.7 s mean, 23 s max). Loaded with one query per relation instead, the
	 * plans come back once each and every relation is filled in as before. TypeORM then runs an employee's load
	 * hook before it loads the employee's user, so the employees' `fullName`, which that hook sets from the user,
	 * is set once the list is loaded (`setLoadedEmployeesFullName`).
	 */
	private static readonly RELATION_LOAD_STRATEGY: 'query' = 'query';

	/**
	 * The relations a plan list loads: the ones every list always loaded (`employee`, `tasks`) and the ones
	 * the caller asks for, as one nested object. A deeper request (`employee.user`) keeps its depth.
	 *
	 * @param always - The relations the list loads whatever the caller asks.
	 * @param requested - The caller's relations, as sent (`employee.user`) or already nested.
	 */
	private static listRelations(
		always: Record<string, true>,
		requested: string[] | FindOptionsRelations<DailyPlan> | undefined
	): FindOptionsRelations<DailyPlan> {
		const merged: Record<string, unknown> = { ...always };
		for (const [relation, value] of Object.entries(parseFindOptionsRelations<DailyPlan>(requested) ?? {})) {
			if (value) {
				merged[relation] = value;
			}
		}
		return merged as FindOptionsRelations<DailyPlan>;
	}

	/**
	 * Create or update a DailyPlan. If the given day already has a DailyPlan,
	 * update it with the provided task. Otherwise, create a new DailyPlan.
	 *
	 * @param partialEntity - Data to create or update the DailyPlan
	 * @returns The created or updated DailyPlan
	 */
	async createDailyPlan(partialEntity: IDailyPlanCreateInput): Promise<IDailyPlan> {
		const { employeeId, organizationId, taskId } = partialEntity;
		const organizationTeamId = partialEntity.organizationTeamId ?? partialEntity.organizationTeam?.id;

		// The owner comes from the request body, so the rule for updating or deleting a plan applies here too.
		// It runs before the employee lookup, so a refusal does not reveal whether that employee exists.
		if (!(await this._managedEmployeeService.canManageEmployee(employeeId, organizationTeamId, organizationId))) {
			throw new ForbiddenException('You can only create daily plans for yourself or for employees you manage.');
		}

		try {
			const tenantId = RequestContext.currentTenantId() ?? partialEntity.tenantId;

			const dailyPlanDate = storedPlanDay(partialEntity.date);

			// Validate employee existence
			const employee = await this._employeeService.findOneByIdString(employeeId);
			if (!employee) {
				throw new NotFoundException('Employee not found');
			}

			// Check for existing DailyPlan
			let dailyPlan = await this.findEmployeeDayPlan(
				tenantId,
				organizationId,
				employeeId,
				organizationTeamId,
				dailyPlanDate
			);

			// If a taskId is provided, the task goes to the DailyPlan
			const task = taskId ? await this._taskService.findOneByIdString(taskId) : null;
			if (taskId && !task) {
				throw new BadRequestException('Task not found');
			}

			// Create the DailyPlan with the task
			if (!dailyPlan) {
				const newPlan = new DailyPlan({
					...partialEntity,
					employeeId: employee.id,
					employee: { id: employee.id },
					tasks: task ? [task] : []
				});
				try {
					// The saved plan, with its generated id: the object passed in is not given one, so a client that
					// created a plan was answered one it could not address (add a task to, update, delete).
					return (await this.save(newPlan)) ?? newPlan;
				} catch (error) {
					// Only one plan per employee, team and day can exist. When a concurrent request created
					// it after the lookup above, this insert is refused and the task goes to that plan.
					dailyPlan = await this.findEmployeeDayPlan(
						tenantId,
						organizationId,
						employeeId,
						organizationTeamId,
						dailyPlanDate
					);
					if (!dailyPlan) {
						throw error;
					}
				}
			}

			// Add the task to the existing DailyPlan
			if (task && !hasTask(dailyPlan, task.id)) {
				await this.addTaskLink(dailyPlan.id, task.id);
				dailyPlan.tasks.push(task);
			}

			return dailyPlan;
		} catch (error) {
			throw new BadRequestException(error); // Clearer error messaging
		}
	}

	/**
	 * Finds the employee's plan for a stored day in a team, with its tasks. Tenant, organization, employee,
	 * team and day are the key of the unique index `IDX_daily_plan_employee_team_day_unique`, so there is
	 * at most one that is not soft-deleted, and only those are read. Without a team, it is the employee's
	 * plan that has no team either.
	 *
	 * @param tenantId - The tenant of the plan
	 * @param organizationId - The organization of the plan
	 * @param employeeId - The employee who owns the plan
	 * @param organizationTeamId - The team of the plan, if any
	 * @param dailyPlanDate - The stored day, as `YYYY-MM-DD` (see storedPlanDay)
	 * @returns The plan, or null when the employee has none that day in that team
	 */
	private async findEmployeeDayPlan(
		tenantId: ID,
		organizationId: ID,
		employeeId: ID,
		organizationTeamId: ID | undefined,
		dailyPlanDate: string
	): Promise<DailyPlan | null> {
		const nextDayDate = moment.utc(dailyPlanDate).add(1, 'day').format('YYYY-MM-DD');

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const item = await this.mikroOrmDailyPlanRepository.findOne(
					{
						tenantId,
						organizationId,
						organizationTeamId: organizationTeamId ?? null,
						employeeId,
						date: { $gte: storedDayStart(dailyPlanDate), $lt: storedDayStart(nextDayDate) }
					} as any,
					{
						populate: ['tasks'] as any[]
					}
				);
				return item ? (this.serialize(item) as DailyPlan) : null;
			}
			case MultiORMEnum.TypeORM:
			default: {
				const query = this.typeOrmDailyPlanRepository.createQueryBuilder('dailyPlan');
				query.setFindOptions({ relations: { tasks: true } });
				query.where(p('"dailyPlan"."tenantId" = :tenantId'), { tenantId });
				query.andWhere(p('"dailyPlan"."organizationId" = :organizationId'), { organizationId });
				if (organizationTeamId) {
					query.andWhere(p('"dailyPlan"."organizationTeamId" = :organizationTeamId'), { organizationTeamId });
				} else {
					query.andWhere(p('"dailyPlan"."organizationTeamId" IS NULL'));
				}
				// Any time on that day. Unlike DATE("date"), a range on the bare column lets the
				// (employeeId, organizationTeamId, date) index narrow the lookup to that day.
				query.andWhere(p(`"dailyPlan"."date" >= :dailyPlanDate AND "dailyPlan"."date" < :nextDayDate`), {
					dailyPlanDate,
					nextDayDate
				});
				query.andWhere(p('"dailyPlan"."employeeId" = :employeeId'), { employeeId });
				return await query.getOne();
			}
		}
	}

	/**
	 * Links a task to a plan with one insert into `daily_plan_task`, which does nothing when the link
	 * already exists. Saving the plan would write its whole task list instead, and drop any link another
	 * request added since the plan was read: TypeORM removes the links missing from the list, and
	 * MikroORM rewrites them all.
	 *
	 * @param dailyPlanId - The plan to link the task to
	 * @param taskId - The task to link
	 */
	private async addTaskLink(dailyPlanId: ID, taskId: ID): Promise<void> {
		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				await this.mikroOrmDailyPlanRepository
					.getKnex()('daily_plan_task')
					.insert({ dailyPlanId, taskId })
					.onConflict(['dailyPlanId', 'taskId'])
					.ignore();
				break;
			case MultiORMEnum.TypeORM:
			default:
				await this.typeOrmDailyPlanRepository
					.createQueryBuilder()
					.insert()
					.into('daily_plan_task')
					.values({ dailyPlanId, taskId })
					.orIgnore()
					.execute();
				break;
		}
	}

	/**
	 * Retrieves daily plans with pagination and additional query options.
	 *
	 * @param options - Pagination and additional query options for filtering and retrieving daily plans.
	 * @returns A promise that resolves to an object containing the list of daily plans and the total count.
	 * @throws BadRequestException - If there's an error during the query.
	 */
	async getAllPlans(options: BaseQueryDTO<DailyPlan>, employeeId?: ID): Promise<IPagination<IDailyPlan>> {
		// Builds its own query, so the check in the CRUD read methods never runs: assert the
		// sensitive-relation table on the client-supplied relations before anything is loaded.
		this.assertRelationsPermitted(options);
		assertCallerColumnsAllowed(this.typeOrmRepository?.metadata, options);
		const organizationTeamId = await this.resolveReadableTeam(options, employeeId);

		try {
			const { where } = options;
			const tenantId = RequestContext.currentTenantId() ?? where?.tenantId;

			switch (this.ormType) {
				case MultiORMEnum.MikroORM: {
					const mikroWhere: any = {
						tenantId,
						organizationId: where?.organizationId
					};
					if (employeeId) mikroWhere.employeeId = employeeId;
					if (organizationTeamId) mikroWhere.organizationTeamId = organizationTeamId;

					const [items, total] = await this.mikroOrmRepository.findAndCount(mikroWhere, {
						...(options?.relations ? { populate: options.relations as any[] } : {}),
						...this.mikroOrmRequestedPage(options)
					});
					return { items: items.map((e) => this.serialize(e)) as DailyPlan[], total };
				}
				case MultiORMEnum.TypeORM:
				default: {
					// Create the initial query
					const query = this.typeOrmDailyPlanRepository.createQueryBuilder(this.tableName);

					const loadsRelations = isNotEmpty(options) && isNotEmpty(options.relations);
					const relations = parseFindOptionsRelations<DailyPlan>(options.relations);

					// Join related entities. Not when the relations are loaded with their own queries (see
					// RELATION_LOAD_STRATEGY): a bare join on `tasks` still answered one plan row per task, and a
					// condition on a relation gets its join from TypeORM itself.
					if (!loadsRelations) {
						query.leftJoin(`${query.alias}.employee`, 'employee');
						query.leftJoin(`${query.alias}.tasks`, 'tasks');
					}

					// Apply optional find options if provided
					query.setFindOptions({
						...(isNotEmpty(options) &&
							isNotEmpty(options.where) && {
								where: options.where
							}),
						...(loadsRelations && {
							relations,
							// See RELATION_LOAD_STRATEGY: the relations are not joined onto the plan rows.
							relationLoadStrategy: DailyPlanService.RELATION_LOAD_STRATEGY
						})
					});

					query.andWhere(p(`"${query.alias}"."tenantId" = :tenantId`), { tenantId });
					query.andWhere(p(`"${query.alias}"."organizationId" = :organizationId`), {
						organizationId: where?.organizationId
					});

					if (employeeId) {
						query.andWhere(p(`"${query.alias}"."employeeId" = :employeeId`), { employeeId });
					}

					if (organizationTeamId) {
						query.andWhere(p(`"${query.alias}"."organizationTeamId" = :organizationTeamId`), {
							organizationTeamId
						});
					}

					this.applyRequestedPage(query, options);

					// Retrieve results and total count
					const [items, total] = await query.getManyAndCount();
					if (loadsRelations) {
						setLoadedEmployeesFullName(items, relations);
					}
					// Return the pagination result
					return { items, total };
				}
			}
		} catch (error) {
			throw new BadRequestException(error);
		}
	}

	/**
	 * Retrieves daily plans for a specific employee with pagination and additional query options.
	 *
	 * @param employeeId - The ID of the employee for whom to retrieve daily plans.
	 * @param options - Pagination and additional query options for filtering and retrieving daily plans.
	 * @returns A promise that resolves to an object containing the list of daily plans and the total count.
	 * @throws BadRequestException - If there's an error during the query.
	 */
	async getDailyPlansByEmployee(options: BaseQueryDTO, employeeId?: ID): Promise<IPagination<IDailyPlan>> {
		// Fetch all daily plans for specific employee
		return await this.getAllPlans(options, employeeId);
	}

	/**
	 * Retrieves daily plans for all employees of a specific team with pagination and additional query options.
	 *
	 * @param teamId - The ID of the team for whom to retrieve daily plans.
	 * @param options - Pagination and additional query options for filtering and retrieving daily plans.
	 * @returns A promise that resolves to an object containing the list of daily plans and the total count.
	 * @throws BadRequestException - If there's an error during the query.
	 */
	async getTeamDailyPlans(options: BaseQueryDTO<DailyPlan>): Promise<IPagination<IDailyPlan>> {
		// Builds its own query, so the check in the CRUD read methods never runs: assert the
		// sensitive-relation table on the client-supplied relations before anything is loaded.
		this.assertRelationsPermitted(options);
		assertCallerColumnsAllowed(this.typeOrmRepository?.metadata, options);
		// The query below already filters on the team from `where`, which is the one checked here.
		await this.resolveReadableTeam(options);

		try {
			// Apply optional find options if provided
			const { where, relations = [] } = options || {};
			const { organizationId, organizationTeamId } = where;
			const tenantId = RequestContext.currentTenantId() ?? where?.tenantId;

			switch (this.ormType) {
				case MultiORMEnum.MikroORM: {
					const mikroWhere: any = {
						tenantId,
						organizationId
					};
					if (organizationTeamId) mikroWhere.organizationTeamId = organizationTeamId;

					const [items, total] = await this.mikroOrmRepository.findAndCount(mikroWhere, {
						populate: ['employee', 'tasks', ...(relations as any[])],
						...this.mikroOrmRequestedPage(options)
					});
					return { items: items.map((e) => this.serialize(e)) as DailyPlan[], total };
				}
				case MultiORMEnum.TypeORM:
				default: {
					// Create the initial query
					const query = this.typeOrmDailyPlanRepository.createQueryBuilder(this.tableName);
					const loadedRelations = DailyPlanService.listRelations({ employee: true, tasks: true }, relations);

					// Join related entities. `employee` and `tasks` are always answered: joined and selected here
					// when the caller asks for nothing more, otherwise loaded with the caller's relations by their
					// own queries (see RELATION_LOAD_STRATEGY), with no join at all — a caller's `tasks` on top of
					// the join here made every plan row one per (task × task).
					if (!isNotEmpty(relations)) {
						query.leftJoinAndSelect(`${query.alias}.employee`, 'employee');
						query.leftJoinAndSelect(`${query.alias}.tasks`, 'tasks');
					}

					query.setFindOptions({
						where: isNotEmpty(where) && where,
						...(isNotEmpty(relations) && {
							relations: loadedRelations,
							relationLoadStrategy: DailyPlanService.RELATION_LOAD_STRATEGY
						})
					});

					// Filter conditions
					query.where(p(`"${query.alias}"."tenantId" = :tenantId`), { tenantId });
					query.andWhere(p(`"${query.alias}"."organizationId" = :organizationId`), { organizationId });

					if (organizationTeamId) {
						query.andWhere(p(`"${query.alias}"."organizationTeamId" = :organizationTeamId`), {
							organizationTeamId
						});
					}

					this.applyRequestedPage(query, options);

					// Retrieve results and total count
					const [items, total] = await query.getManyAndCount();
					if (isNotEmpty(relations)) {
						setLoadedEmployeesFullName(items, loadedRelations);
					}

					// Return the pagination result
					return { items, total };
				}
			}
		} catch (error) {
			console.log('Error while fetching daily plans for team');
			throw new HttpException(`Failed to fetch daily plans for team: ${error.message}`, HttpStatus.BAD_REQUEST);
		}
	}

	/**
	 * Refuses a plan read unless the caller belongs to the team it names, and returns the team the read
	 * must then be limited to.
	 *
	 * A caller with CHANGE_SELECTED_EMPLOYEE skips the membership check and reads any team, or the whole
	 * organization when no team is named, and so does an organization-wide viewer without an employee
	 * record, the same exception `ManagedEmployeeService.filterAccessibleEmployeeIds` makes. An employee
	 * reading their own plans skips it too. A team these callers name still limits the read, so both ORM
	 * branches return the same plans. Anyone else must name a team they are an active member or manager of.
	 *
	 * @param options - The request's query options, whose `where` names the team as the client sent it
	 * @param ownerId - The employee whose plans are read, when the route is limited to one
	 * @returns The team to filter on, or undefined when no usable team was named and the caller needs none
	 * @throws ForbiddenException when the caller may not read those plans
	 */
	private async resolveReadableTeam(options: BaseQueryDTO | undefined, ownerId?: ID): Promise<ID | undefined> {
		const organizationTeamId: unknown = options?.where?.organizationTeamId;

		// A repeated or nested query value is not a string, and a malformed id would make the uuid
		// comparison fail: neither names a team, so neither reaches the membership query.
		const requestedTeamId =
			typeof organizationTeamId === 'string' && isUUID(organizationTeamId) ? organizationTeamId : undefined;

		if (RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE)) {
			return requestedTeamId;
		}

		const employeeId = RequestContext.currentEmployeeId();

		if (!employeeId && RequestContext.hasPermission(PermissionsEnum.ALL_ORG_VIEW)) {
			return requestedTeamId;
		}

		if (employeeId && ownerId === employeeId) {
			return requestedTeamId;
		}

		const isMember =
			!!requestedTeamId && (await this._managedEmployeeService.isMemberOfTeam(employeeId, requestedTeamId));

		if (!isMember) {
			throw new ForbiddenException('You can only read the daily plans of a team you belong to.');
		}

		return requestedTeamId;
	}

	/**
	 * The answer of another route, with the daily plans loaded beside its records (an employee's, a team's, a task's)
	 * left out where the caller may not read them. The rule is the one of the plan routes (see
	 * {@link resolveReadableTeam}): their own plans, those of a team they belong to, and every plan for a caller who
	 * may act for any employee or who views the whole organization without being an employee. A plan of no team is also
	 * answered to a manager of its employee.
	 *
	 * @param answer - The answer of a route, whose lists of plans are changed in place.
	 * @returns `answer`.
	 */
	async withReadableLoadedPlans<T>(answer: T): Promise<T> {
		const holders = holdersOfDailyPlans(answer);
		if (holders.length === 0 || this.readsEveryPlan()) {
			return answer;
		}

		const loadedIds = holders.flatMap(({ dailyPlans }) => dailyPlans.map((plan) => plan?.id)).filter(Boolean);
		const readableIds = await this.keepReadablePlanIds(uniq(loadedIds));
		for (const holder of holders) {
			// A plan read without its id cannot be told from another's: it is left out too
			holder.dailyPlans = holder.dailyPlans.filter((plan) => readableIds.has(plan?.id));
		}
		return answer;
	}

	/** Whether the caller holds a grant the plan routes ask for. */
	private mayUsePlanRoutes(): boolean {
		return RequestContext.hasAnyPermission([PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.DAILY_PLAN_READ]);
	}

	/** Whether the plan routes answer the caller the plans of any employee. */
	private readsEveryPlan(): boolean {
		if (!this.mayUsePlanRoutes()) {
			return false;
		}
		if (RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE)) {
			return true;
		}
		const hasEmployee = !!RequestContext.currentUser()?.employeeId;
		return !hasEmployee && RequestContext.hasPermission(PermissionsEnum.ALL_ORG_VIEW);
	}

	/**
	 * Keeps the plans a caller who does not read them all may read.
	 *
	 * Who a plan belongs to is read here rather than off the loaded rows: those carry only the columns the request
	 * selected, and MikroORM leaves the id columns of a relation unset. TypeORM reads it under either ORM.
	 */
	private async keepReadablePlanIds(planIds: ID[]): Promise<Set<ID>> {
		const readableIds = new Set<ID>();
		const tenantId = RequestContext.currentTenantId();
		const employeeId = RequestContext.currentUser()?.employeeId;
		if (!tenantId || !employeeId) {
			return readableIds;
		}

		const isReadable = this.planReadCheck(employeeId);
		for (const ids of chunk(planIds, PLANS_PER_LOOKUP)) {
			const plans: PlanOwnership[] = await this.typeOrmDailyPlanRepository.find({
				select: { id: true, employeeId: true, organizationTeamId: true, organizationId: true },
				where: { id: In(ids), tenantId },
				withDeleted: true
			});
			for (const plan of plans) {
				if (await isReadable(plan)) {
					readableIds.add(plan.id);
				}
			}
		}
		return readableIds;
	}

	/**
	 * Tells whether an employee may read a plan, looking up each team and each employee once.
	 *
	 * @param employeeId - The caller's employee.
	 */
	private planReadCheck(employeeId: ID): (plan: PlanOwnership) => Promise<boolean> {
		const mayUsePlanRoutes = this.mayUsePlanRoutes();
		const belongsToTeam = memoize((teamId: ID) => this._managedEmployeeService.isMemberOfTeam(employeeId, teamId));
		const managesEmployeeOf = memoize(
			(plan: PlanOwnership) =>
				this._managedEmployeeService.canManageEmployee(plan.employeeId, undefined, plan.organizationId),
			(plan: PlanOwnership) => `${plan.employeeId}:${plan.organizationId}`
		);

		return async (plan) => {
			if (plan.employeeId === employeeId) {
				return true;
			}
			if (!mayUsePlanRoutes) {
				return false;
			}
			if (plan.organizationTeamId) {
				return await belongsToTeam(plan.organizationTeamId);
			}
			return await managesEmployeeOf(plan);
		};
	}

	/**
	 * Limits a plan list to the page the client asked for, only when it sent `take`: the clients that
	 * sort plans into today, upcoming and past days read the whole list.
	 *
	 * Pages follow the plan date, and the id breaks ties so that no plan repeats or goes missing from one
	 * page to the next.
	 *
	 * @param query The plan list query, filters already applied
	 * @param options The client query
	 */
	private applyRequestedPage(query: SelectQueryBuilder<DailyPlan>, options: BaseQueryDTO): void {
		const page = resolveRequestedPage(options);
		if (!page) {
			return;
		}
		query.orderBy(`${query.alias}.date`, 'ASC').addOrderBy(`${query.alias}.id`, 'ASC');
		query.skip(page.offset).take(page.limit);
	}

	/**
	 * The MikroORM find options for the page the client asked for, in the same order as
	 * `applyRequestedPage`, or none when it sent no `take`.
	 *
	 * @param options The client query
	 */
	private mikroOrmRequestedPage(options: BaseQueryDTO) {
		const page = resolveRequestedPage(options);
		if (!page) {
			return {};
		}
		return { orderBy: { date: 'ASC', id: 'ASC' } as const, limit: page.limit, offset: page.offset };
	}

	/**
	 * Retrieves daily plans for the current employee based on given pagination options.
	 *
	 * @param options Pagination options for fetching daily plans.
	 * @returns A promise resolving to daily plans for the current employee.
	 */
	async getMyPlans(options: BaseQueryDTO<DailyPlan>): Promise<IPagination<IDailyPlan>> {
		// Read from the user: `currentEmployeeId()` is null for a CHANGE_SELECTED_EMPLOYEE holder even when
		// they have an employee record, and this route only ever reads the caller's own plans.
		const currentEmployeeId = RequestContext.currentUser()?.employeeId;

		// A caller without an employee record owns no plans. Passing no owner on would read the whole
		// organization for the callers that skip the team check.
		if (!currentEmployeeId) {
			return { items: [], total: 0 };
		}

		// Fetch daily plans for the current employee
		return await this.getAllPlans(options, currentEmployeeId);
	}

	/**
	 * Fetches a daily plan with manager access control.
	 * Checks if the current user has permission to access the plan (either global permission or manager access).
	 *
	 * @param planId - The ID of the daily plan
	 * @param employeeId - The employee ID who owns the plan
	 * @param tenantId - The tenant ID
	 * @param organizationId - The organization ID
	 * @returns The daily plan with tasks relation
	 * @throws NotFoundException if plan doesn't exist or user doesn't have access
	 */
	private async getManagedDailyPlanOrThrow(
		planId: ID,
		employeeId: ID,
		tenantId: ID,
		organizationId: ID
	): Promise<IDailyPlan> {
		// Check if user has global permission
		const hasGlobalPermission = RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE);

		let dailyPlan: IDailyPlan;

		if (hasGlobalPermission) {
			// User has global permission → Use normal flow (no bypass needed)
			dailyPlan = await this.findOneByIdString(planId, {
				where: {
					employeeId,
					tenantId,
					organizationId
				},
				relations: { tasks: true }
			});
		} else {
			// User is potentially a manager → Check access first.
			// Step 1: Fetch minimal data to get the plan's owner, team and organization.
			// This read must run without the automatic employee filter: for a caller without
			// CHANGE_SELECTED_EMPLOYEE that filter overrides `employeeId` with the caller's own id, so a
			// plan owned by anyone else would never be found and the manager check below could never run.
			// The bypass covers this single read only; access is decided before anything is returned.
			const { success, record: planTeamInfo } = await this.withoutEmployeeFilter(() =>
				this.findOneOrFailByOptions({
					where: {
						id: planId,
						employeeId,
						tenantId,
						organizationId
					}
				})
			);

			// Step 2: Check if current user can manage the plan's owner in the plan's team.
			// The owner and the organization come from the stored plan, not from the request body, so
			// the check stays anchored to the record itself.
			// Note: We throw the same generic error whether the plan doesn't exist or the user lacks permission
			// to avoid leaking information about which plan IDs exist in the system
			const canManage =
				success &&
				!!planTeamInfo &&
				(await this._managedEmployeeService.canManageEmployee(
					planTeamInfo.employeeId ?? employeeId,
					planTeamInfo.organizationTeamId,
					planTeamInfo.organizationId ?? organizationId
				));

			if (!canManage) {
				throw new NotFoundException('Daily plan not found or you do not have permission to access it');
			}

			// Step 3: Access verified → Fetch full data with bypass
			dailyPlan = await this.withoutEmployeeFilter(async () => {
				return await this.findOneByIdString(planId, {
					where: {
						employeeId,
						tenantId,
						organizationId
					},
					relations: { tasks: true }
				});
			});
		}

		if (!dailyPlan) {
			throw new NotFoundException('Daily plan not found');
		}

		return dailyPlan;
	}

	/**
	 * Keeps the plans the caller may change, checking the owner against each plan's stored team as
	 * getManagedDailyPlanOrThrow does for a single plan. Each team is checked once.
	 *
	 * @param plans - Plans of one employee in one organization
	 * @param employeeId - The owner of the plans
	 * @param organizationId - The organization of the plans
	 * @returns The plans whose team lets the caller manage the owner
	 */
	private async keepManagedPlans(plans: DailyPlan[], employeeId: ID, organizationId: ID): Promise<DailyPlan[]> {
		const teamIds = Array.from(new Set(plans.map((plan) => plan.organizationTeamId ?? undefined)));
		const allowed = await Promise.all(
			teamIds.map((teamId) => this._managedEmployeeService.canManageEmployee(employeeId, teamId, organizationId))
		);
		const managedTeamIds = new Set(teamIds.filter((_, index) => allowed[index]));

		return plans.filter((plan) => managedTeamIds.has(plan.organizationTeamId ?? undefined));
	}

	/**
	 * Deletes a daily plan the caller owns or manages.
	 *
	 * The inherited implementation narrows the criteria to the caller's own employeeId, so a manager
	 * deleting a member's plan matched no row and the route answered 200 with `{ affected: 0 }`.
	 *
	 * @param criteria - The plan id, or find conditions when called internally
	 * @param options - Additional find options forwarded to the base implementation
	 * @returns The delete result
	 * @throws NotFoundException if the plan does not exist or the caller may not act on its owner
	 * @throws BadRequestException if an id is given together with additional where conditions
	 */
	public async delete(
		criteria: string | FindOptionsWhere<DailyPlan>,
		options?: LegacyFindOneOptions<DailyPlan>
	): Promise<DeleteResult> {
		// Only the route passes a plain id. Anything else keeps the inherited behaviour, so the bypass
		// below can never combine with a condition object and widen the deletion to the whole tenant.
		if (typeof criteria !== 'string') {
			return await super.delete(criteria, options);
		}

		// The inherited implementation merges options.where over the criteria, so a where carrying an id
		// would replace the one authorized below and delete another plan inside the bypass. No caller
		// needs that combination, so it is refused rather than silently narrowed.
		if (options?.where) {
			throw new BadRequestException('Deleting a daily plan by id does not accept where conditions');
		}

		const tenantId = RequestContext.currentTenantId();

		// This read must run without the automatic employee filter, otherwise a plan owned by anyone
		// else is never found and the check below could never run. It covers this single read only.
		const { success, record: plan } = await this.withoutEmployeeFilter(() =>
			this.findOneOrFailByOptions({ where: { id: criteria, tenantId } })
		);

		// The owner, the team and the organization come from the stored plan, never from the request.
		// The error does not say whether the plan exists, so plan ids stay unguessable.
		const canManage =
			success &&
			!!plan &&
			(await this._managedEmployeeService.canManageEmployee(
				plan.employeeId,
				plan.organizationTeamId,
				plan.organizationId
			));

		if (!canManage) {
			throw new NotFoundException('Daily plan not found or you do not have permission to access it');
		}

		const result = await this.withoutEmployeeFilter(() => super.delete(criteria, options));

		if (!result.affected) {
			throw new NotFoundException('Daily plan not found');
		}

		return result;
	}

	/**
	 * Add a task to a specified daily plan.
	 *
	 * @param planId - The unique identifier of the daily plan to which the task will be added.
	 * @param input - An object containing details about the task to add, including task ID, employee ID, and organization ID.
	 * @returns The updated daily plan with the newly added task.
	 */
	async addTaskToPlan(planId: ID, input: IDailyPlanTasksUpdateInput): Promise<IDailyPlan> {
		try {
			const tenantId = RequestContext.currentTenantId();
			const { employeeId, taskId, organizationId } = input;

			// Fetch daily plan with access control
			const dailyPlan = await this.getManagedDailyPlanOrThrow(planId, employeeId, tenantId, organizationId);

			// Fetch the task to be added
			const taskToAdd = await this._taskService.findOneByIdString(taskId, {
				where: { organizationId, tenantId }
			});

			// A retried request or a double click: the plan already holds the task, nothing to write.
			if (hasTask(dailyPlan, taskId)) {
				return dailyPlan;
			}

			// Add the new task to the daily plan's tasks array
			dailyPlan.tasks.push(taskToAdd);

			// Save the updated daily plan
			try {
				return await this.save(dailyPlan);
			} catch (error) {
				// A concurrent request for the same task can commit between the read above and this write,
				// and the (dailyPlanId, taskId) primary key then rejects this insert. The plan holds the
				// task either way, which is what the caller asked for. If the re-read fails too, the save
				// error is the one that explains the failure, so it is the one rethrown.
				const currentPlan = await this.getManagedDailyPlanOrThrow(
					planId,
					employeeId,
					tenantId,
					organizationId
				).catch((): IDailyPlan => null);
				if (currentPlan && hasTask(currentPlan, taskId)) {
					return currentPlan;
				}
				throw error;
			}
		} catch (error) {
			// Preserve HTTP exceptions (NotFoundException, etc.), only wrap non-HTTP errors
			if (error instanceof HttpException) {
				throw error;
			}
			throw new BadRequestException(error.message);
		}
	}

	/**
	 * Delete task from a given daily plan
	 *
	 * @param  planId The unique identifier of the daily plan to which the task will be removed.
	 * @param input - An object containing details about the task to remove, including task ID, employee ID, and organization ID.
	 * @returns The updated daily plan without the deleted task.
	 */
	async removeTaskFromPlan(planId: ID, input: IDailyPlanTasksUpdateInput): Promise<IDailyPlan> {
		try {
			const tenantId = RequestContext.currentTenantId();
			const { employeeId, taskId, organizationId } = input;

			// Fetch daily plan with access control
			const dailyPlan = await this.getManagedDailyPlanOrThrow(planId, employeeId, tenantId, organizationId);

			// Get task to be removed
			const taskToRemove = await this._taskService.findOneByIdString(taskId, {
				where: { organizationId, tenantId }
			});

			if (!taskToRemove) {
				throw new BadRequestException('The task to remove not found');
			}

			// Remove the task form the daily plan's tasks array
			const { tasks } = dailyPlan;
			dailyPlan.tasks = tasks.filter((task) => task.id !== taskId);

			// Save and return the updated daily plan
			return await this.save(dailyPlan);
		} catch (error) {
			// Preserve HTTP exceptions (NotFoundException, BadRequestException, etc.), only wrap non-HTTP errors
			if (error instanceof HttpException) {
				throw error;
			}
			throw new BadRequestException(error.message);
		}
	}

	/**
	 * Delete task from a many daily plans
	 *
	 * @param  taskId The unique identifier of the task to removed from daily plans.
	 * @param input - An object containing details about the plans to update, including employee ID, and organization ID.
	 * @returns The updated daily plans without the deleted task.
	 */

	async removeTaskFromManyPlans(taskId: ID, input: IDailyPlansTasksUpdateInput): Promise<IDailyPlan[]> {
		try {
			const tenantId = RequestContext.currentTenantId();
			const { employeeId, organizationId, organizationTeamId } = input;
			// No list means every plan holding the task. The GraphQL mutation forwards the list as `planIds`.
			const plansIds =
				input.plansIds ?? (input as IDailyPlansTasksUpdateInput & { planIds?: ID[] }).planIds ?? [];
			const currentDate = removalCutoffDay(input.today);

			// The employee comes from the request body, so the caller must be allowed to act on them.
			// The message matches the not-found case below, so a probe cannot tell the two apart.
			const canManage = await this._managedEmployeeService.canManageEmployee(
				employeeId,
				organizationTeamId,
				organizationId
			);

			if (!canManage) {
				throw new BadRequestException('Daily plans not found');
			}

			// Initial query for finding daily plans
			let dailyPlansToUpdate: DailyPlan[];

			switch (this.ormType) {
				case MultiORMEnum.MikroORM: {
					const mikroWhere: any = {
						tenantId,
						organizationId,
						employeeId,
						date: { $gte: storedDayStart(currentDate) }
					};

					// Without a team, the plans of every team and of none: each stored team is checked below.
					if (organizationTeamId) {
						mikroWhere.organizationTeamId = organizationTeamId;
					}

					if (plansIds.length > 0) {
						mikroWhere.id = { $in: plansIds };
					} else {
						mikroWhere.tasks = { id: taskId };
					}

					const items = await this.mikroOrmDailyPlanRepository.find(mikroWhere as any, {
						populate: ['employee', 'tasks', 'employee.user'] as any[]
					});
					dailyPlansToUpdate = items.map((e) => this.serialize(e)) as DailyPlan[];
					break;
				}
				case MultiORMEnum.TypeORM:
				default: {
					// Initial query
					const query = this.typeOrmDailyPlanRepository.createQueryBuilder(this.tableName);

					// Joins
					query.leftJoinAndSelect(`${query.alias}.employee`, 'employee');
					query.leftJoinAndSelect(`${query.alias}.tasks`, 'tasks');
					query.leftJoinAndSelect('employee.user', 'user');

					// Conditions
					query.where(p(`"${query.alias}"."tenantId" = :tenantId`), { tenantId });
					query.andWhere(p(`"${query.alias}"."organizationId" = :organizationId`), { organizationId });
					// Without a team, the plans of every team and of none: each stored team is checked below.
					if (organizationTeamId) {
						query.andWhere(p(`"${query.alias}"."organizationTeamId" = :organizationTeamId`), {
							organizationTeamId
						});
					}
					query.andWhere(p(`"${query.alias}"."employeeId" = :employeeId`), { employeeId });

					// Find condition must include only today and future plans
					query.andWhere(p(`"${query.alias}"."date" >= :currentDate`), { currentDate });

					if (plansIds.length > 0) {
						query.andWhere(p(`${query.alias}.id IN (:...plansIds)`), { plansIds });
					} else {
						query.andWhere((qb: SelectQueryBuilder<any>) => {
							const subQuery = qb.subQuery();
							subQuery
								.select(p('"daily_plan_task"."dailyPlanId"'))
								.from(p('daily_plan_task'), p('daily_plan_task'));
							subQuery.andWhere(p('"daily_plan_task"."taskId" = :taskId'), { taskId });

							return p(`${query.alias}.id IN `) + subQuery.distinct(true).getQuery();
						});
					}

					dailyPlansToUpdate = await query.getMany();
					break;
				}
			}

			// Without a team, the check above lets in a manager of any one of the employee's teams, so each
			// plan is kept only if its own team allows it, as for a single plan.
			if (!organizationTeamId) {
				dailyPlansToUpdate = await this.keepManagedPlans(dailyPlansToUpdate, employeeId, organizationId);
			}

			if (dailyPlansToUpdate.length < 1) {
				throw new BadRequestException('Daily plans not found');
			}

			// Get task to be removed
			const taskToRemove = await this._taskService.findOneByIdString(taskId, {
				where: { organizationId, tenantId }
			});

			if (!taskToRemove) {
				throw new BadRequestException('The task to remove not found');
			}

			const updatedPlans = dailyPlansToUpdate.map((plan) => {
				const { tasks } = plan;
				plan.tasks = tasks.filter((task) => task.id !== taskId);
				return plan;
			});

			// save and return the updatedDailyPlan
			return await this.saveMany(updatedPlans);
		} catch (error) {
			// Preserve HTTP exceptions (BadRequestException, etc.), only wrap non-HTTP errors
			if (error instanceof HttpException) {
				throw error;
			}
			throw new BadRequestException(error.message);
		}
	}

	/**
	 * UPDATE Daily plan
	 *
	 * @param id - The unique identifier of the daily plan to be updated.
	 * @param partialEntity - An object with data to update, including organization ID and employee ID.
	 * @returns The updated daily plan including related tasks.
	 * @memberof DailyPlanService
	 */
	async updateDailyPlan(id: ID, partialEntity: IDailyPlanUpdateInput): Promise<IDailyPlan | UpdateResult> {
		try {
			const { employeeId, organizationId } = partialEntity;

			// Get the tenant ID from the current Request
			const currentTenantId = RequestContext.currentTenantId();

			// Fetch daily plan with access control
			const dailyPlan = await this.getManagedDailyPlanOrThrow(id, employeeId, currentTenantId, organizationId);

			// Return the updated daily plan
			const updatedDailyPlan = Object.assign(dailyPlan, {
				...partialEntity,
				tasks: dailyPlan.tasks
			});
			return await this.save(updatedDailyPlan);
		} catch (error) {
			// Preserve HTTP exceptions (NotFoundException, etc.), only wrap non-HTTP errors
			if (error instanceof HttpException) {
				throw error;
			}
			throw new BadRequestException(error.message);
		}
	}

	/**
	 * Retrieves daily plans for a specific task including employee
	 * @param options pagination and additional query options
	 * @param taskId - The ID of the task for whom to retrieve daily plans.
	 * @returns A promise that resolves to an object containing the list of plans and total count
	 */
	async getDailyPlansByTask(options: BaseQueryDTO, taskId: ID): Promise<IPagination<IDailyPlan>> {
		const organizationTeamId = await this.resolveReadableTeam(options);

		try {
			const { where } = options;
			const { organizationId } = where;
			const tenantId = RequestContext.currentTenantId();

			switch (this.ormType) {
				case MultiORMEnum.MikroORM: {
					const mikroWhere: any = {
						tenantId,
						organizationId,
						tasks: { id: taskId }
					};
					if (organizationTeamId) mikroWhere.organizationTeamId = organizationTeamId;

					const [items, total] = await this.mikroOrmRepository.findAndCount(mikroWhere, {
						populate: ['employee', 'tasks', 'employee.user'] as any[],
						...this.mikroOrmRequestedPage(options)
					});
					return { items: items.map((e) => this.serialize(e)) as DailyPlan[], total };
				}
				case MultiORMEnum.TypeORM:
				default: {
					// Initial query
					const query = this.typeOrmDailyPlanRepository.createQueryBuilder(this.tableName);
					const relations: FindOptionsRelations<DailyPlan> = { employee: { user: true }, tasks: true };

					// The employee, their user and the tasks of every plan, loaded with one query each rather than
					// joined (see RELATION_LOAD_STRATEGY): the task join alone answered each plan once per task.
					query.setFindOptions({
						relations,
						relationLoadStrategy: DailyPlanService.RELATION_LOAD_STRATEGY
					});

					// Conditions
					query.andWhere(p(`"${query.alias}"."tenantId" = :tenantId`), { tenantId });
					query.andWhere(p(`"${query.alias}"."organizationId" = :organizationId`), { organizationId });

					if (organizationTeamId) {
						query.andWhere(p(`"${query.alias}"."organizationTeamId" = :organizationTeamId`), {
							organizationTeamId
						});
					}

					query.andWhere((qb: SelectQueryBuilder<any>) => {
						const subQuery = qb.subQuery();
						subQuery
							.select(p('"daily_plan_task"."dailyPlanId"'))
							.from(p('daily_plan_task'), p('daily_plan_task'));
						subQuery.andWhere(p('"daily_plan_task"."taskId" = :taskId'), { taskId });

						return p(`${query.alias}.id IN `) + subQuery.distinct(true).getQuery();
					});

					this.applyRequestedPage(query, options);

					// Retrieves results and total count
					const [items, total] = await query.getManyAndCount();
					setLoadedEmployeesFullName(items, relations);

					return { items, total };
				}
			}
		} catch (error) {
			throw new BadRequestException(error);
		}
	}
}
