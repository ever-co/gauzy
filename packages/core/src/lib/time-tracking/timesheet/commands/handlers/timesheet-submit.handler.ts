import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { NotAcceptableException, NotFoundException, Optional } from '@nestjs/common';
import { DataSource, EntityManager, FindOptionsWhere, In, Not, IsNull } from 'typeorm';
import { ID, ITimesheet } from '@gauzy/contracts';
import { isEmpty } from '@gauzy/utils';
import { EmailService } from './../../../../email-send/email.service';
import { TimesheetSubmitCommand } from '../timesheet-submit.command';
import { TimeSheetService } from '../../timesheet.service';
import { Timesheet } from '../../timesheet.entity';
import { readTimesheetsAsChanged, TimesheetStatusEventsService } from '../../timesheet-status-events.service';
import { ITimesheetStatusChange, TimesheetStatusTransition } from '../../../time-tracking-events';

/**
 * The timesheet service with its TypeORM repository bound to a transaction's manager, so that its scoped reads and
 * writes take part in that transaction (the view `TaskService.inUpdateTransaction` writes a task through).
 *
 * @param service The timesheet service.
 * @param manager The manager of the transaction.
 */
function timesheetServiceIn(service: TimeSheetService, manager: EntityManager): TimeSheetService {
	return Object.create(service, {
		typeOrmRepository: { value: manager.getRepository(Timesheet), configurable: true }
	});
}

/**
 * The submission or withdrawal of a timesheet, from the timesheet as the change left it: a submit or a withdrawal
 * keeps its status, so the status before it is the same.
 *
 * @param manager The manager to read the timesheet through.
 * @param timesheetId The timesheet.
 * @param transition How it changed.
 */
async function submissionChangesOf(
	manager: EntityManager,
	timesheetId: ID,
	transition: TimesheetStatusTransition
): Promise<ITimesheetStatusChange[]> {
	const timesheets = await readTimesheetsAsChanged(manager, [timesheetId]);
	return timesheets.map((timesheet) => ({ timesheet, transition, previousStatus: timesheet.status ?? null }));
}

@CommandHandler(TimesheetSubmitCommand)
export class TimesheetSubmitHandler implements ICommandHandler<TimesheetSubmitCommand> {
	constructor(
		readonly _timeSheetService: TimeSheetService,
		readonly _emailService: EmailService,
		// Tell of each submission and withdrawal in the outbox while a consumer listens for them; a handler built
		// without them writes as before.
		@Optional() private readonly dataSource?: DataSource,
		@Optional() private readonly statusEvents?: TimesheetStatusEventsService
	) {}

	/**
	 * Marks one timesheet as submitted, only while it is still not submitted.
	 *
	 * @param service The timesheet service the write goes through: a transaction's view of it, when the submission is
	 * told of in that transaction.
	 * @returns `true` when this call made the timesheet submitted, `false` when another submit got there first.
	 */
	private async claim(
		id: ID,
		organizationId: ID,
		submittedAt: Date,
		service: TimeSheetService = this._timeSheetService
	): Promise<boolean> {
		return await this.changeWhileMatching(service, { id, organizationId, submittedAt: IsNull() }, { submittedAt });
	}

	/**
	 * Clears the submission of one timesheet, only while it is still submitted.
	 *
	 * @returns `true` when this call withdrew the timesheet, `false` when another withdrawal got there first.
	 */
	private async claimWithdrawal(id: ID, organizationId: ID, service: TimeSheetService): Promise<boolean> {
		const stillSubmitted = { id, organizationId, submittedAt: Not(IsNull()) };
		return await this.changeWhileMatching(service, stillSubmitted, { submittedAt: null });
	}

	/**
	 * Writes the change to the one timesheet the criteria match, only while they still match it.
	 *
	 * @returns Whether this call changed the timesheet.
	 */
	private async changeWhileMatching(
		service: TimeSheetService,
		where: FindOptionsWhere<Timesheet>,
		change: Partial<ITimesheet>
	): Promise<boolean> {
		try {
			const result = await service.update(where, change);
			// One `UPDATE ... WHERE submittedAt IS NULL` (or `IS NOT NULL`) statement: the database lets a single caller
			// change the row, and `affected` says whether that caller was this one (both ORMs report it).
			return ((result as { affected?: number } | undefined)?.affected ?? 0) > 0;
		} catch (error) {
			// `update` by criteria throws when no row matches any more: another submit (or withdrawal) won the race
			if (error instanceof NotFoundException) {
				return false;
			}
			throw error;
		}
	}

	/**
	 * Whether the submissions and withdrawals are told of in the outbox: only while a consumer listens for them, and
	 * with the data source the timesheets are read back through.
	 */
	private announcesChanges(): boolean {
		const hasDataSource = Boolean(this.dataSource);
		const isConsumed = this.statusEvents?.isConsumed() === true;
		return hasDataSource && isConsumed;
	}

	/**
	 * Runs one change of one timesheet that goes through only while the row still allows it, and tells of it once it
	 * went through, from the timesheet as the change left it: read in the change's transaction where the outbox can
	 * share it (the row stays locked by the change, so no other change of it comes between), right after the change
	 * otherwise.
	 *
	 * @param timesheetId The timesheet.
	 * @param transition How it changes.
	 * @param change The change, through the timesheet service it is handed.
	 * @returns Whether the change went through.
	 */
	private async changeAnnounced(
		timesheetId: ID,
		transition: TimesheetStatusTransition,
		change: (service: TimeSheetService) => Promise<boolean>
	): Promise<boolean> {
		const read = (manager: EntityManager) => submissionChangesOf(manager, timesheetId, transition);
		if (this.statusEvents.appendsWithinWrites()) {
			return await this.dataSource.transaction(async (manager) => {
				const changed = await change(timesheetServiceIn(this._timeSheetService, manager));
				if (changed) {
					const changes = await this.statusEvents.readChanges(manager, read);
					await this.statusEvents.recordWithin(manager, changes);
				}
				return changed;
			});
		}
		const changed = await change(this._timeSheetService);
		if (changed) {
			const changes = await this.statusEvents.readChanges(this.dataSource.manager, read);
			await this.statusEvents.record(changes);
		}
		return changed;
	}

	/**
	 * Claims one pending timesheet (see {@link claim}) and, when the change is announced, tells of its submission (see
	 * {@link changeAnnounced}).
	 *
	 * @param timesheet The timesheet, as read pending.
	 * @param announces Whether the change is announced (see {@link announcesChanges}).
	 * @returns Whether this call made the timesheet submitted.
	 */
	private async submitOne(
		timesheet: ITimesheet,
		organizationId: ID,
		submittedAt: Date,
		announces: boolean
	): Promise<boolean> {
		if (!announces) {
			return await this.claim(timesheet.id, organizationId, submittedAt);
		}
		return await this.changeAnnounced(timesheet.id, TimesheetStatusTransition.SUBMITTED, (service) =>
			this.claim(timesheet.id, organizationId, submittedAt, service)
		);
	}

	/**
	 * Withdraws the timesheets and tells of each one this call withdrew: each submitted timesheet is withdrawn on its
	 * own, only while it is still submitted (see {@link claimWithdrawal}), so two overlapping withdrawals tell of it
	 * once, and a timesheet submitted meanwhile is left submitted. Refused as an unannounced withdrawal is when none of
	 * the timesheets is one the caller may change; every withdrawal is awaited, and the first that failed is reported.
	 */
	private async withdrawAnnounced(ids: ID[], organizationId: ID): Promise<void> {
		await this._timeSheetService.findOneByWhereOptions({ id: In(ids), organizationId });
		const submitted = await this._timeSheetService.find({
			where: { id: In(ids), organizationId, submittedAt: Not(IsNull()) }
		});
		const outcomes = await Promise.allSettled(
			submitted.map(({ id }) =>
				this.changeAnnounced(id, TimesheetStatusTransition.WITHDRAWN, (service) =>
					this.claimWithdrawal(id, organizationId, service)
				)
			)
		);
		const failed = outcomes.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
		if (failed) {
			throw failed.reason;
		}
	}

	/**
	 * Submits multiple timesheets by updating their status and sending notifications.
	 *
	 * @param {TimesheetSubmitCommand} command - The command containing timesheet IDs and submission status.
	 * @returns {Promise<ITimesheet[]>} - A promise resolving to the submitted timesheets.
	 *
	 * @throws {NotAcceptableException} - If no timesheet IDs are provided.
	 *
	 * @description
	 * This method updates the submission status of multiple timesheets. If the status is 'submit',
	 * it marks them as submitted by setting `submittedAt` to the current date. It then retrieves
	 * the updated timesheets and sends email notifications to employees.
	 */
	public async execute(command: TimesheetSubmitCommand): Promise<ITimesheet[]> {
		const { input } = command;
		let { ids, status, organizationId } = input;

		// Validate input
		if (isEmpty(ids)) {
			throw new NotAcceptableException('You cannot submit a timesheet without providing IDs');
		}

		// Normalize `ids` to always be an array
		ids = Array.isArray(ids) ? ids : [ids];

		const isSubmit = status === 'submit';
		const announcesChanges = this.announcesChanges();

		// Timesheets that are already submitted keep their original `submittedAt` and are not announced again:
		// a repeated submit (double click, retried request, a bulk submit that overlaps) used to move the
		// submission time forward and email the employee once more for every call.
		const newlySubmittedIds = new Set<ID>();
		// The first claim that failed for another reason than a lost race, reported once the rest is announced
		let claimFailure: unknown;

		if (isSubmit) {
			const pending = await this._timeSheetService.find({
				where: { id: In(ids), organizationId, submittedAt: IsNull() }
			});

			// Each timesheet is claimed on its own, guarded by `submittedAt IS NULL` in the statement itself.
			// When two submits overlap, both may have read the timesheet as pending, but only one write can
			// still match: the loser neither moves the timestamp nor emails, and is not reported as an error.
			// Every claim is awaited, so one that fails does not hide the ones that committed: those are no
			// longer pending, so a retry would never announce them.
			const submittedAt = new Date();
			const outcomes = await Promise.allSettled(
				pending.map((timesheet) => this.submitOne(timesheet, organizationId, submittedAt, announcesChanges))
			);
			outcomes.forEach((outcome, index) => {
				if (outcome.status === 'fulfilled') {
					if (outcome.value) {
						newlySubmittedIds.add(pending[index].id);
					}
				} else if (claimFailure === undefined) {
					claimFailure = outcome.reason;
				}
			});

			// Nothing this call submitted is left to announce: the failure is the whole answer
			if (claimFailure !== undefined && newlySubmittedIds.size === 0) {
				throw claimFailure;
			}
		} else if (announcesChanges) {
			await this.withdrawAnnounced(ids, organizationId);
		} else {
			await this._timeSheetService.update({ id: In(ids), organizationId }, { submittedAt: null });
		}

		// Fetch updated timesheets with employee and user details
		const timesheets = await this._timeSheetService.find({
			relations: { employee: { user: true } },
			where: {
				id: In(ids),
				organizationId,
				submittedAt: Not(IsNull())
			},
			select: {
				employee: {
					id: true,
					organizationId: true,
					user: {
						id: true,
						firstName: true,
						lastName: true,
						email: true
					}
				}
			}
		});

		// Send email notifications
		if (isSubmit) {
			timesheets.forEach((timesheet: ITimesheet) => {
				// Only the timesheets this call submitted are announced
				if (!newlySubmittedIds.has(timesheet.id)) {
					return;
				}
				// Retrieve employee and user details
				const employee = timesheet.employee;
				// Send email notification to employee
				if (employee?.user?.email) {
					this._emailService.timesheetSubmit(employee.user.email, timesheet);
				}
			});
		}

		// The timesheets this call did submit are announced; the claim that failed is still reported, and a retry
		// submits it (the others are no longer pending, so they are neither stamped nor emailed again)
		if (claimFailure !== undefined) {
			throw claimFailure;
		}

		return timesheets;
	}
}
