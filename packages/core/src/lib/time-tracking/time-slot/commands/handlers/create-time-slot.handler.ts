import { BadRequestException, NotFoundException, Logger } from '@nestjs/common';
import { CommandBus, CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { In } from 'typeorm';
import * as moment from 'moment';
import { pick } from 'underscore';
import { ID, ITimeLog, ITimeSlot, PermissionsEnum, TimeLogSourceEnum, TimeLogType } from '@gauzy/contracts';
import { isEmpty, isNotEmpty } from '@gauzy/utils';
import { prepareSQLQuery as p } from './../../../../database/database.helper';
import { MultiORM, MultiORMEnum, getORMType } from './../../../../core/utils';
import { RequestContext } from '../../../../core/context';
import { assertGraphNotForeign } from '../../../../core/crud/nested-graph-ownership.helper';
import { CreateTimeSlotCommand } from '../create-time-slot.command';
import { BulkActivitiesSaveCommand } from '../../../activity/commands';
import { TimeSlotMergeCommand } from './../time-slot-merge.command';
import { TypeOrmEmployeeRepository } from '../../../../employee/repository/type-orm-employee.repository';
import { TypeOrmTimeLogRepository } from '../../../time-log/repository/type-orm-time-log.repository';
import { MikroOrmTimeLogRepository } from '../../../time-log/repository/mikro-orm-time-log.repository';
import { TypeOrmTimeSlotRepository } from '../../repository/type-orm-time-slot.repository';
import { MikroOrmTimeSlotRepository } from '../../repository/mikro-orm-time-slot.repository';
import { TimeSlot } from './../../time-slot.entity';
import { ActivityMeasurement } from '../../activity-measurement';

/**
 * The columns a new slot takes from the request: the tracked values the desktop timer and the agents send, and
 * nothing that names a row.
 *
 * `POST /timesheet/time-slot` takes its body unvalidated, and a new slot used to be built from all of it. TypeORM's
 * `save` updates the row a body `id` names, so a caller could post another employee's slot id, of any tenant, and
 * have that slot rewritten as their own and returned with its screenshots; and the cascading `screenshots`,
 * `timeSlotMinutes` and `timeSlotSessions` (or an `employee`/`tenant` relation) would have been written as sent.
 * The owner, tenant and organization are set from the context below, the time logs and activities by this handler.
 */
const NEW_SLOT_COLUMNS: string[] = [
	'startedAt',
	'duration',
	'keyboard',
	'mouse',
	'overall',
	'location',
	'kbMouseActivity',
	'locationActivity',
	'customActivity'
];

@CommandHandler(CreateTimeSlotCommand)
export class CreateTimeSlotHandler implements ICommandHandler<CreateTimeSlotCommand> {
	protected ormType: MultiORM = getORMType();
	private readonly logger = new Logger(CreateTimeSlotHandler.name);

	constructor(
		readonly typeOrmTimeSlotRepository: TypeOrmTimeSlotRepository,
		readonly mikroOrmTimeSlotRepository: MikroOrmTimeSlotRepository,
		readonly typeOrmTimeLogRepository: TypeOrmTimeLogRepository,
		readonly mikroOrmTimeLogRepository: MikroOrmTimeLogRepository,
		readonly typeOrmEmployeeRepository: TypeOrmEmployeeRepository,
		private readonly _commandBus: CommandBus,
		private readonly _activityMeasurement: ActivityMeasurement
	) {}

	/**
	 * Executes the creation or retrieval of a time slot for the given command.
	 * It manages the retrieval of existing time slots, time logs, and activities,
	 * handles permissions, and ensures the time slot is created or updated appropriately.
	 * Also, it merges the time slot into a 10-minute interval if applicable.
	 *
	 * @param {CreateTimeSlotCommand} command - The command containing the input parameters for the time slot creation.
	 * @returns {Promise<TimeSlot>} - A promise that resolves to the created or updated TimeSlot instance.
	 */
	public async execute(command: CreateTimeSlotCommand): Promise<TimeSlot> {
		const { input, forceDelete } = command;
		let {
			organizationId,
			employeeId,
			projectId,
			activities = [],
			source = TimeLogSourceEnum.DESKTOP,
			logType = TimeLogType.TRACKED
		} = input;

		this.log(() => `Time Slot Request - Input: ${JSON.stringify(input)}`);

		// A break holds no time slots: a slot is worked time, which a break never is
		if (logType === TimeLogType.BREAK) {
			throw new BadRequestException('A break holds no time slots.');
		}

		const tenantId = RequestContext.currentTenantId() || input.tenantId; // Retrieve the current tenant ID
		const user = RequestContext.currentUser(); // Retrieve the current user
		const hasChangeEmployeePermission = RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE);

		// Check if the logged user does not have employee selection permission
		if (!hasChangeEmployeePermission || (isEmpty(employeeId) && RequestContext.currentEmployeeId())) {
			// Assign current employeeId if not provided in the request payload
			employeeId = RequestContext.currentEmployeeId();
		}

		// A time slot always belongs to an employee (NOT NULL column). Fail here rather than later:
		// an empty id used to be dropped from the employee lookup below, which then resolved the
		// FIRST employee of the tenant and built the slot in that employee's organization.
		if (isEmpty(employeeId)) {
			throw new BadRequestException('Employee context is required to create a time slot');
		}

		/*
		 * If organization not found in request then assign current logged user organization
		 */
		if (isEmpty(organizationId)) {
			const employee = await this.typeOrmEmployeeRepository.findOneBy({ id: employeeId, tenantId });
			if (!employee) {
				throw new NotFoundException('Employee not found or not in tenant');
			}
			organizationId = employee.organizationId || RequestContext.currentOrganizationId();
		} else {
			// The slot is written through the repository, past the check the base service's writes make
			const { manager, metadata } = this.typeOrmTimeSlotRepository;
			await assertGraphNotForeign(manager, metadata, [{ organizationId }], tenantId);
		}

		// Input.startedAt is a string, so convert it to a Date object
		input.startedAt = moment(input.startedAt).utc().set('millisecond', 0).toDate();

		// Define the minimum and maximum dates for the time slot
		const minDate = input.startedAt;
		const maxDate = input.startedAt;

		let timeSlot: ITimeSlot;
		try {
			switch (this.ormType) {
				case MultiORMEnum.MikroORM: {
					const em = this.mikroOrmTimeSlotRepository.getEntityManager();
					const found = await em.findOneOrFail(
						'TimeSlot',
						{
							tenantId,
							organizationId,
							employeeId,
							startedAt: input.startedAt
						} as any,
						{
							populate: ['timeLogs']
						}
					);
					timeSlot = found as any;
					break;
				}
				case MultiORMEnum.TypeORM:
				default: {
					// Find TimeLog for TimeSlot Range
					const query = this.typeOrmTimeSlotRepository.createQueryBuilder();
					query.leftJoinAndSelect(`${query.alias}.timeLogs`, 'timeLogs');

					// Add where clauses
					query.where(p(`"${query.alias}"."tenantId" = :tenantId`), { tenantId });
					query.andWhere(p(`"${query.alias}"."organizationId" = :organizationId`), { organizationId });
					query.andWhere(p(`"${query.alias}"."employeeId" = :employeeId`), { employeeId });
					query.andWhere(p(`"${query.alias}"."startedAt" = :startedAt`), { startedAt: input.startedAt });

					this.log(
						() =>
							`Get Time Slot Query & Parameters For employee (${user.name}): ${query.getQueryAndParameters()}`
					);

					// Get the last time slot
					timeSlot = await query.getOneOrFail();
					break;
				}
			}
		} catch (error) {
			// Create a new TimeSlot instance if not found, from the slot's own values only (see NEW_SLOT_COLUMNS)
			const tracked: Partial<ITimeSlot> = pick(input, NEW_SLOT_COLUMNS);
			await this._activityMeasurement.discardUnmeasured([tracked], { tenantId, organizationId });
			timeSlot = new TimeSlot({
				...tracked,
				tenantId,
				organizationId,
				employeeId,
				timeLogs: []
			});
		}

		try {
			switch (this.ormType) {
				case MultiORMEnum.MikroORM: {
					const em = this.mikroOrmTimeLogRepository.getEntityManager();
					// Find TimeLog for TimeSlot Range
					const timeLog = await em.findOneOrFail(
						'TimeLog',
						{
							tenantId,
							organizationId,
							employeeId,
							source,
							logType,
							stoppedAt: { $ne: null }
						} as any,
						{
							orderBy: { createdAt: 'DESC' } as any
						}
					);
					this.log(() => `Found timelog for specific timeLog: ${JSON.stringify(timeLog)}`);
					timeSlot.timeLogs.push(timeLog as any);
					break;
				}
				case MultiORMEnum.TypeORM:
				default: {
					// Find TimeLog for TimeSlot Range
					const query = this.typeOrmTimeLogRepository.createQueryBuilder();
					// Add where clauses
					query.where(p(`"${query.alias}"."tenantId" = :tenantId`), { tenantId });
					query.andWhere(p(`"${query.alias}"."organizationId" = :organizationId`), { organizationId });
					query.andWhere(p(`"${query.alias}"."employeeId" = :employeeId`), { employeeId });
					query.andWhere(p(`"${query.alias}"."source" = :source`), { source });
					query.andWhere(p(`"${query.alias}"."logType" = :logType`), { logType });
					query.andWhere(p(`"${query.alias}"."stoppedAt" IS NOT NULL`));
					// Add order by clause
					query.addOrderBy(p(`"${query.alias}"."createdAt"`), 'DESC');
					// Only the newest row is read: `getOne` takes the first of whatever the query returns, and
					// without a limit that is every stopped log of the employee (thousands, on a busy desktop).
					query.limit(1);
					this.log(() => `Find timelog for specific query: ${query.getQueryAndParameters()}`);
					// Get the last time log
					const timeLog = await query.getOneOrFail();
					this.log(() => `Found timelog for specific timeLog: ${JSON.stringify(timeLog)}`);
					timeSlot.timeLogs.push(timeLog);
					break;
				}
			}
		} catch (error) {
			if (input.timeLogId) {
				// Convert input.timeLogId to an array if it's not already
				const timeLogIds: ID[] = [].concat(input.timeLogId);

				switch (this.ormType) {
					case MultiORMEnum.MikroORM: {
						const em = this.mikroOrmTimeLogRepository.getEntityManager();
						const timeLogs = await em.find('TimeLog', {
							id: { $in: timeLogIds },
							tenantId,
							organizationId,
							source,
							logType,
							employeeId,
							stoppedAt: { $ne: null }
						} as any);
						this.log(
							() =>
								`Recent time logs using timelog ids for employee (${user.name}): ${JSON.stringify(timeLogs)}`
						);
						timeSlot.timeLogs.push(...(timeLogs as any[]));
						break;
					}
					case MultiORMEnum.TypeORM:
					default: {
						// Reuse the base query and add the condition for timeLogIds
						const query = this.typeOrmTimeLogRepository.createQueryBuilder();

						// Add where clauses
						query.where(p(`"${query.alias}"."id" IN (:...timeLogIds)`), { timeLogIds });
						query.andWhere(p(`"${query.alias}"."tenantId" = :tenantId`), { tenantId });
						query.andWhere(p(`"${query.alias}"."organizationId" = :organizationId`), { organizationId });
						query.andWhere(p(`"${query.alias}"."source" = :source`), { source });
						query.andWhere(p(`"${query.alias}"."logType" = :logType`), { logType });
						query.andWhere(p(`"${query.alias}"."employeeId" = :employeeId`), { employeeId });
						query.andWhere(p(`"${query.alias}"."stoppedAt" IS NOT NULL`));
						this.log(
							() =>
								`Timelog query for timeLog IDs for employee (${user.name}): ${query.getQueryAndParameters()}`
						);
						// Retrieve time logs
						const timeLogs = await query.getMany();
						this.log(
							() =>
								`Recent time logs using timelog ids for employee (${user.name}): ${JSON.stringify(timeLogs)}`
						);
						timeSlot.timeLogs.push(...timeLogs);
						break;
					}
				}
			}
		}

		// Map only running time logs to an array of IDs
		const ids: ID[] = timeSlot.timeLogs.filter((log: ITimeLog) => log.isRunning).map((log) => log.id);
		// Set stoppedAt to current time
		const stoppedAt = moment.utc().toDate();

		// Only update running timer
		if (isNotEmpty(ids)) {
			switch (this.ormType) {
				case MultiORMEnum.MikroORM: {
					const knex = this.mikroOrmTimeLogRepository.getKnex();
					await knex('time_log')
						.withSchema(knex.userParams.schema)
						.whereIn('id', ids)
						.andWhere('isRunning', true)
						.update({ stoppedAt });
					break;
				}
				case MultiORMEnum.TypeORM:
				default:
					await this.typeOrmTimeLogRepository.update(
						{
							id: In(ids),
							isRunning: true
						},
						{ stoppedAt }
					);
					break;
			}
		}

		this.log(() => `Bulk activities save parameters employee (${user.name}): ${JSON.stringify({ activities })}`);

		// Save bulk activities
		const bulkActivities = await this._commandBus.execute(
			new BulkActivitiesSaveCommand({
				organizationId,
				employeeId,
				activities,
				projectId
			})
		);

		// Update the time slot's activities
		timeSlot.activities = bulkActivities || [];

		// Save the time slot
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const em = this.mikroOrmTimeSlotRepository.getEntityManager();
				await em.persistAndFlush(timeSlot);
				break;
			}
			case MultiORMEnum.TypeORM:
			default:
				await this.typeOrmTimeSlotRepository.save(timeSlot);
				break;
		}

		// Merge timeSlots into 10 minutes slots
		let [mergedTimeSlot] = await this._commandBus.execute(
			new TimeSlotMergeCommand(organizationId, employeeId, minDate, maxDate, forceDelete)
		);

		this.log(() => `Newly Created Merged Time Slots: ${JSON.stringify(mergedTimeSlot)}`);

		if (mergedTimeSlot) {
			timeSlot = mergedTimeSlot;
		}

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const em = this.mikroOrmTimeSlotRepository.getEntityManager();
				return (await em.findOne('TimeSlot', { id: timeSlot.id } as any, {
					populate: ['timeLogs', 'screenshots']
				})) as any;
			}
			case MultiORMEnum.TypeORM:
			default:
				return await this.typeOrmTimeSlotRepository.findOne({
					where: { id: timeSlot.id },
					relations: { timeLogs: true, screenshots: true }
				});
		}
	}

	/**
	 * Diagnostic trace of a time-slot creation, at debug level.
	 *
	 * This handler runs for every time slot the desktop and agent trackers post. It used to print four
	 * `console.log` lines per message — with the time logs and activities serialized — on every call,
	 * whatever LOG_LEVEL said. The message is now built only when debug logging is on.
	 *
	 * @param message - Builds the message to be logged.
	 */
	private log(message: () => string): void {
		if (Logger.isLevelEnabled('debug')) {
			this.logger.debug(message());
		}
	}
}
