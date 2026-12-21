import { ICommandHandler, CommandHandler } from '@nestjs/cqrs';
import { chain, pluck } from 'underscore';
import * as moment from 'moment';
import { IReportDayGroupByEmployee, ITimeLog } from '@gauzy/contracts';
import { GetTimeLogGroupByEmployeeCommand } from '../get-time-log-group-by-employee.command';
import { calculateAverage, calculateAverageActivity, tagsOfReportRow, teamOfReportRow } from './../../time-log.utils';
import { clientRatesOfReportRow, rateOfReportRow } from '../../time-log-pricing';
import { mayReadMoneyOfLogEmployee } from '../../../../employee/employee-money';

@CommandHandler(GetTimeLogGroupByEmployeeCommand)
export class GetTimeLogGroupByEmployeeHandler implements ICommandHandler<GetTimeLogGroupByEmployeeCommand> {
	/**
	 * Executes the command to generate a time log report grouped by employee.
	 * @param command The command containing time logs and other parameters.
	 * @returns A Promise that resolves to the generated report grouped by employee.
	 */
	public async execute(command: GetTimeLogGroupByEmployeeCommand): Promise<IReportDayGroupByEmployee> {
		const { timeLogs, timeZone = moment.tz.guess(), statesTeam } = command;

		const dailyLogs: any = chain(timeLogs)
			.groupBy((log: ITimeLog) => log.employeeId)
			.map((byEmployeeLogs: ITimeLog[]) => {
				// Calculate average duration for specific date range.
				const avgDuration = calculateAverage(pluck(byEmployeeLogs, 'duration'));

				// Calculate average activity for specific date range.
				const avgActivity = calculateAverageActivity(
					chain(byEmployeeLogs).pluck('timeSlots').flatten(true).value()
				);

				// Extract employee information
				const employee = byEmployeeLogs.length > 0 ? byEmployeeLogs[0].employee : null;

				const byDate = chain(byEmployeeLogs)
					.groupBy((log: ITimeLog) => moment.utc(log.startedAt).tz(timeZone).format('YYYY-MM-DD'))
					.map((byDateLogs: ITimeLog[], date) => ({
						date,
						projectLogs: this.getGroupByProject(byDateLogs, statesTeam)
					}))
					.value();

				return {
					employee,
					logs: byDate,
					sum: avgDuration || null,
					activity: parseFloat(parseFloat(avgActivity + '').toFixed(2))
				};
			})
			.value();

		return dailyLogs;
	}

	/**
	 * Groups time logs by employee and calculates average duration and activity for each project.
	 * @param logs An array of time logs.
	 * @param statesTeam Whether each task row states its log's team.
	 * @returns An array containing logs grouped by employee with calculated averages.
	 */
	getGroupByProject(logs: ITimeLog[], statesTeam = false) {
		const byProject = chain(logs)
			.groupBy('projectId')
			.map((timeLogs: ITimeLog[]) => {
				// Calculate average duration of the employee for specific project.
				const sum = calculateAverage(pluck(timeLogs, 'duration'));

				// Calculate Average activity of the employee
				const avgActivity = calculateAverageActivity(chain(timeLogs).pluck('timeSlots').flatten(true).value());

				// Retrieve employee details
				const project = timeLogs.length > 0 ? timeLogs[0].project : null;

				const tasks = timeLogs.map((log) => ({
					task: log.task,
					description: log.description,
					duration: log.duration,
					client: log.organizationContact
						? log.organizationContact
						: project
						? project.organizationContact
						: null,
					...teamOfReportRow(log, statesTeam),
					...rateOfReportRow(log, mayReadMoneyOfLogEmployee),
					...clientRatesOfReportRow(log),
					...tagsOfReportRow(log)
				}));
				return {
					tasks,
					project,
					sum,
					activity: parseFloat(parseFloat(avgActivity + '').toFixed(2))
				};
			})
			.value();

		return byProject;
	}
}
