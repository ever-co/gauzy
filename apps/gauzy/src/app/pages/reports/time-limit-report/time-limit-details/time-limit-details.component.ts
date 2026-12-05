import { ChangeDetectionStrategy, ChangeDetectorRef, Component, inject, Input, OnInit } from '@angular/core';
import { NbDialogRef } from '@nebular/theme';
import moment from 'moment-timezone';
import { omit } from 'underscore';
import {
	IEmployee,
	IGetTimeLimitReportInput,
	IGetTimeLogInput,
	IOrganizationProject,
	ITimeLog,
	TimeFormatEnum,
	TimeLogType
} from '@gauzy/contracts';
import { toUtcOffset } from '@gauzy/ui-core/common';
import { TimesheetService } from '@gauzy/ui-core/core';

/** One employee's line of the time limit report, as the table holds it. */
export interface ITimeLimitRow {
	employee: IEmployee;
	duration: number;
	durationPercentage: number | string;
	limit: number;
}

/** A day of the period, and the time the employee logged on it. */
interface ITimeLimitDay {
	date: string;
	duration: number;
}

/** A project (or no project) and the time the employee logged against it in the period. */
interface ITimeLimitProject {
	id: string;
	project: IOrganizationProject | null;
	duration: number;
	share: number;
}

/** A client (or no client) and the time the employee logged for it in the period. */
interface ITimeLimitClient {
	id: string;
	name: string | null;
	duration: number;
	share: number;
}

/** A task (or the entries without one, per project) and the time logged against it in the period. */
interface ITimeLimitTask {
	id: string;
	taskId: string | null;
	projectId: string | null;
	title: string | null;
	projectName: string | null;
	duration: number;
	entries: number;
}

/** How the period's time splits by the way it was logged. */
interface ITimeLimitTypeShare {
	type: TimeLogType;
	label: string;
	duration: number;
	share: number;
}

/** How many tasks and time entries the dialog lists. */
const MAX_TASKS = 8;
const MAX_ENTRIES = 15;

const API_DATE_FORMAT = 'YYYY-MM-DD HH:mm:ss';

/** The types a worked period splits into, in the order the split bar draws them. */
const TYPE_ORDER: { type: TimeLogType; label: string }[] = [
	{ type: TimeLogType.TRACKED, label: 'REPORT_PAGE.TIME_LIMIT.DETAILS.TRACKED' },
	{ type: TimeLogType.MANUAL, label: 'REPORT_PAGE.TIME_LIMIT.DETAILS.MANUAL' },
	{ type: TimeLogType.IDLE, label: 'REPORT_PAGE.TIME_LIMIT.DETAILS.IDLE' },
	{ type: TimeLogType.RESUMED, label: 'REPORT_PAGE.TIME_LIMIT.DETAILS.RESUMED' }
];

/**
 * The details of one line of the Weekly / Daily Limits report: the employee's limit for the period against the time
 * they logged, and where that time went - day by day, by type, project, client and task, entry by entry.
 *
 * The four headline figures are the row's own, so the dialog never disagrees with the line it was opened from; the
 * rest is read once from the employee's time logs for this period only, with the report's other filters.
 */
@Component({
	selector: 'ga-time-limit-details',
	templateUrl: './time-limit-details.component.html',
	styleUrls: ['./time-limit-details.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class TimeLimitDetailsComponent implements OnInit {
	private readonly _dialogRef = inject<NbDialogRef<TimeLimitDetailsComponent>>(NbDialogRef);
	private readonly _timesheetService = inject(TimesheetService);
	private readonly _cd = inject(ChangeDetectorRef);

	/** The report line. */
	@Input() row: ITimeLimitRow;
	/** The first day of the period the line covers (YYYY-MM-DD, in the report's zone). */
	@Input() date: string;
	/** The period the report is read by. */
	@Input() duration: 'day' | 'week' | 'month' = 'week';
	/** The request the report was loaded with. */
	@Input() request: IGetTimeLimitReportInput;
	/** The first and last day of the report's date range (YYYY-MM-DD). */
	@Input() rangeStart: string;
	@Input() rangeEnd: string;
	/** The time format the report's filters chose. */
	@Input() timeFormat: TimeFormatEnum | undefined;

	public days: ITimeLimitDay[] = [];
	public projects: ITimeLimitProject[] = [];
	public clients: ITimeLimitClient[] = [];
	public tasks: ITimeLimitTask[] = [];
	public types: ITimeLimitTypeShare[] = [];
	/** The period's time entries, oldest first, as many as the dialog lists. */
	public entries: ITimeLog[] = [];
	/** All the period's time entries. */
	public entryCount = 0;
	public billable = 0;
	/** Average activity over the period's time slots, as a whole percentage; `null` with no slots. */
	public activity: number | null = null;
	public firstStart: Date | string | null = null;
	public lastStop: Date | string | null = null;
	public loading = false;
	public failed = false;

	/** The first and last day of the period, inside the report's range. */
	public from: string;
	public to: string;

	ngOnInit(): void {
		if (!this.row) {
			return;
		}
		this.setPeriod();
		this.loadBreakdown();
	}

	get timeZone(): string {
		const timeZone = this.request?.timeZone;
		return timeZone && moment.tz.zone(timeZone) ? timeZone : moment.tz.guess();
	}

	get employeeName(): string {
		const user = this.row?.employee?.user;
		return user?.name || [user?.firstName, user?.lastName].filter(Boolean).join(' ');
	}

	get spent(): number {
		return Number(this.row?.duration) || 0;
	}

	get limit(): number {
		return Number(this.row?.limit) || 0;
	}

	get remaining(): number {
		return Math.max(this.limit - this.spent, 0);
	}

	get overLimit(): number {
		return this.limit > 0 ? Math.max(this.spent - this.limit, 0) : 0;
	}

	get percentage(): number {
		return Number(this.row?.durationPercentage) || 0;
	}

	get isMultiDay(): boolean {
		return this.from !== this.to;
	}

	/** The longest day, the 100% of the day bars. */
	get maxDay(): number {
		return Math.max(...this.days.map((day) => day.duration), 0);
	}

	/** Days in the period the employee logged any time on. */
	get daysWorked(): number {
		return this.days.filter((day) => day.duration > 0).length;
	}

	/** The day the employee logged the most time on; `null` with none. */
	get busiestDay(): ITimeLimitDay | null {
		return this.days.reduce<ITimeLimitDay | null>(
			(best, day) => (day.duration > 0 && (!best || day.duration > best.duration) ? day : best),
			null
		);
	}

	/** The breakdown's own total: what the bars and shares are measured against. */
	get breakdownTotal(): number {
		return this.days.reduce((sum, day) => sum + day.duration, 0);
	}

	get dailyAverage(): number {
		return this.daysWorked > 0 ? Math.round(this.breakdownTotal / this.daysWorked) : 0;
	}

	get billableShare(): number {
		return this.percentOf(this.billable, this.breakdownTotal);
	}

	/** The time entries the list leaves out. */
	get moreEntries(): number {
		return Math.max(this.entryCount - this.entries.length, 0);
	}

	widthOf(value: number, of: number): number {
		return of > 0 ? Math.min((value * 100) / of, 100) : 0;
	}

	/** An entry's duration in seconds. */
	durationOf(log: ITimeLog): number {
		return Number(log.duration) || 0;
	}

	/** A project's own page; `null` without a project. */
	projectLink(projectId: string | null | undefined): string[] | null {
		return projectId ? ['/pages/organization/projects/view', projectId] : null;
	}

	/** A task's own page; `null` without a task. */
	taskLink(taskId: string | null | undefined): string[] | null {
		return taskId ? ['/pages/tasks/view', taskId] : null;
	}

	close(): void {
		this._dialogRef.close();
	}

	/**
	 * The period the line covers - the day, or the week (or month) that starts on `date` - cut to the report's range,
	 * which can start or end part-way through it.
	 */
	private setPeriod(): void {
		const start = moment(this.date, 'YYYY-MM-DD');
		const end =
			this.duration === 'day'
				? start.clone()
				: this.duration === 'month'
				? start.clone().endOf('month')
				: start.clone().add(6, 'days');

		const rangeStart = this.rangeStart ? moment(this.rangeStart, 'YYYY-MM-DD') : null;
		const rangeEnd = this.rangeEnd ? moment(this.rangeEnd, 'YYYY-MM-DD') : null;

		const from = rangeStart && rangeStart.isAfter(start) ? rangeStart : start;
		const to = rangeEnd && rangeEnd.isBefore(end, 'day') ? rangeEnd : end;

		this.from = from.format('YYYY-MM-DD');
		this.to = (to.isBefore(from) ? from : to).format('YYYY-MM-DD');

		// Every day of the period, so a day off shows as a day off rather than going missing
		const days: ITimeLimitDay[] = [];
		for (const day = moment(this.from, 'YYYY-MM-DD'); day.isSameOrBefore(this.to, 'day'); day.add(1, 'day')) {
			days.push({ date: day.format('YYYY-MM-DD'), duration: 0 });
		}
		this.days = days;
	}

	/**
	 * Reads the employee's time logs in the period, with their slots' activity, and folds them into the dialog's
	 * figures and lists.
	 */
	private async loadBreakdown(): Promise<void> {
		const employeeId = this.row?.employee?.id;
		if (!employeeId || !this.request) {
			return;
		}

		// The period's bounds, kept inside the bounds the report itself was read with
		let startDate = toUtcOffset(moment(this.from, 'YYYY-MM-DD').startOf('day'), this.timeZone).format(
			API_DATE_FORMAT
		);
		let endDate = toUtcOffset(moment(this.to, 'YYYY-MM-DD').endOf('day'), this.timeZone).format(API_DATE_FORMAT);
		if (typeof this.request.startDate === 'string' && this.request.startDate > startDate) {
			startDate = this.request.startDate;
		}
		if (typeof this.request.endDate === 'string' && this.request.endDate < endDate) {
			endDate = this.request.endDate;
		}

		// The report's own filters, for this employee and this period; the limit's `duration` is not a log filter
		const request: IGetTimeLogInput = {
			...omit(this.request, 'duration'),
			employeeIds: [employeeId],
			startDate,
			endDate
		};

		this.loading = true;
		this.failed = false;

		try {
			const logs = await this._timesheetService.getTimeLogs(request, [
				'project',
				'task',
				'organizationContact',
				'timeSlots'
			]);
			this.buildBreakdown((logs || []).filter((log) => log.logType !== TimeLogType.BREAK));
		} catch (error) {
			console.error('Error while loading the time limit details', error);
			this.failed = true;
		} finally {
			this.loading = false;
			this._cd.markForCheck();
		}
	}

	private buildBreakdown(logs: ITimeLog[]): void {
		const sorted = [...logs].sort((a, b) => moment(a.startedAt).valueOf() - moment(b.startedAt).valueOf());

		const byDay = new Map<string, number>();
		const byProject = new Map<string, ITimeLimitProject>();
		const byClient = new Map<string, ITimeLimitClient>();
		const byTask = new Map<string, ITimeLimitTask>();
		const byType = new Map<TimeLogType, number>();
		let billable = 0;
		let slotOverall = 0;
		let slotDuration = 0;

		for (const log of sorted) {
			const duration = this.durationOf(log);
			const date = moment.utc(log.startedAt).tz(this.timeZone).format('YYYY-MM-DD');
			byDay.set(date, (byDay.get(date) || 0) + duration);

			const projectId = log.project?.id || 'none';
			const project = byProject.get(projectId) || { id: projectId, project: log.project || null, duration: 0, share: 0 };
			project.duration += duration;
			byProject.set(projectId, project);

			const clientId = log.organizationContact?.id || 'none';
			const client = byClient.get(clientId) || {
				id: clientId,
				name: log.organizationContact?.name || null,
				duration: 0,
				share: 0
			};
			client.duration += duration;
			byClient.set(clientId, client);

			const taskId = log.task?.id ? `task:${log.task.id}` : `none:${projectId}`;
			const task = byTask.get(taskId) || {
				id: taskId,
				taskId: log.task?.id || null,
				projectId: log.project?.id || null,
				title: log.task?.title || null,
				projectName: log.project?.name || null,
				duration: 0,
				entries: 0
			};
			task.duration += duration;
			task.entries += 1;
			byTask.set(taskId, task);

			const type = (log.logType as TimeLogType) || TimeLogType.TRACKED;
			byType.set(type, (byType.get(type) || 0) + duration);

			if (log.isBillable) {
				billable += duration;
			}

			for (const slot of log.timeSlots || []) {
				slotOverall += Number(slot.overall) || 0;
				slotDuration += Number(slot.duration) || 0;
			}
		}

		this.days = this.days.map((day) => ({ ...day, duration: byDay.get(day.date) || 0 }));
		const total = this.breakdownTotal;

		this.projects = [...byProject.values()]
			.map((project) => ({ ...project, share: this.percentOf(project.duration, total) }))
			.sort((a, b) => b.duration - a.duration);

		// A client list that only says "no client" adds nothing
		const clients = [...byClient.values()]
			.map((client) => ({ ...client, share: this.percentOf(client.duration, total) }))
			.sort((a, b) => b.duration - a.duration);
		this.clients = clients.some((client) => client.id !== 'none') ? clients : [];

		this.tasks = [...byTask.values()].sort((a, b) => b.duration - a.duration).slice(0, MAX_TASKS);

		this.types = TYPE_ORDER.filter(({ type }) => byType.get(type) > 0).map(({ type, label }) => ({
			type,
			label,
			duration: byType.get(type),
			share: this.percentOf(byType.get(type), total)
		}));

		this.billable = billable;
		this.activity = slotDuration > 0 ? Math.round((slotOverall * 100) / slotDuration) : null;
		this.entryCount = sorted.length;
		this.entries = sorted.slice(0, MAX_ENTRIES);
		this.firstStart = sorted.length ? sorted[0].startedAt : null;

		const lastStop = sorted.reduce<moment.Moment | null>((latest, log) => {
			const stop = moment(log.stoppedAt || log.startedAt);
			return !latest || stop.isAfter(latest) ? stop : latest;
		}, null);
		this.lastStop = lastStop ? lastStop.toISOString() : null;
	}

	private percentOf(value: number, of: number): number {
		return of > 0 ? Math.round((value * 100) / of) : 0;
	}
}
