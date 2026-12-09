import {
	IExpense,
	IExpenseReportGroupByDate,
	IExpenseReportGroupByEmployee,
	IExpenseReportGroupByProject
} from '@gauzy/contracts';
import { Injectable } from '@nestjs/common';
import * as moment from 'moment';
import { chain } from 'underscore';

@Injectable()
export class ExpenseMapService {
	constructor() {}

	mapByDate(expenses: IExpense[]): IExpenseReportGroupByDate[] {
		const dailyLogs: any = this.groupByDate(expenses)
			.map((byDateExpense: IExpense[], date) => {
				const sum = this.getDurationSum(byDateExpense);
				const byEmployee = this.groupByEmployee(byDateExpense)
					.map((byEmployeeExpense: IExpense[]) => {
						const byProject = this.groupByProject(byEmployeeExpense)
							.map((byProjectExpense: IExpense[]) => {
								const project =
									byProjectExpense.length > 0 && byProjectExpense[0]
										? byProjectExpense[0].project
										: null;

								return {
									project,
									expanse: byProjectExpense.map((row) => this.mapExpensePercentage(row, sum))
								};
							})
							.value();

						const employee =
							byEmployeeExpense.length > 0 && byEmployeeExpense[0] ? byEmployeeExpense[0].employee : null;
						return {
							employee,
							projects: byProject
						};
					})
					.value();

				return {
					date,
					employees: byEmployee
				};
			})
			.value();
		return dailyLogs;
	}

	mapByEmployee(expenses: IExpense[]): IExpenseReportGroupByEmployee[] {
		const byEmployee: any = this.groupByEmployee(expenses)
			.map((byEmployeeExpense: IExpense[]) => {
				const sum = this.getDurationSum(byEmployeeExpense);
				const dailyLogs = this.groupByDate(byEmployeeExpense)
					.map((byDateExpense: IExpense[], date) => {
						const byProject = this.groupByProject(byDateExpense)
							.map((byProjectExpense: IExpense[]) => {
								const project =
									byProjectExpense.length > 0 && byProjectExpense[0]
										? byProjectExpense[0].project
										: null;
								return {
									project,
									expanse: byProjectExpense.map((row) => this.mapExpensePercentage(row, sum))
								};
							})
							.value();

						return {
							date,
							projects: byProject
						};
					})
					.value();

				const employee =
					byEmployeeExpense.length > 0 && byEmployeeExpense[0] ? byEmployeeExpense[0].employee : null;
				return {
					employee,
					dates: dailyLogs
				};
			})
			.value();
		return byEmployee;
	}

	mapByProject(expenses: IExpense[]): IExpenseReportGroupByProject[] {
		const byEmployee: any = this.groupByProject(expenses)
			.map((byProjectExpense: IExpense[]) => {
				const sum = this.getDurationSum(byProjectExpense);

				const dailyLogs = this.groupByDate(byProjectExpense)
					.map((byDateExpense: IExpense[], date) => {
						const byProject = this.groupByEmployee(byDateExpense)
							.map((byEmployeeExpense: IExpense[]) => {
								const employee =
									byEmployeeExpense.length > 0 && byEmployeeExpense[0]
										? byEmployeeExpense[0].employee
										: null;
								return {
									employee,
									expanse: byEmployeeExpense.map((row) => this.mapExpensePercentage(row, sum))
								};
							})
							.value();

						return {
							date,
							employees: byProject
						};
					})
					.value();

				const project = byProjectExpense.length > 0 && byProjectExpense[0] ? byProjectExpense[0].project : null;
				return {
					project,
					dates: dailyLogs
				};
			})
			.value();
		return byEmployee;
	}

	private groupByProject(expenses: IExpense[]) {
		return chain(expenses).groupBy((expanse) => {
			return expanse.projectId;
		});
	}

	private groupByDate(expenses: IExpense[]) {
		return chain(expenses).groupBy((expanse) => {
			return moment.utc(expanse.valueDate).add(1, 'day').format('YYYY-MM-DD');
		});
	}

	private groupByEmployee(expenses: IExpense[]) {
		return chain(expenses).groupBy((expanse) => {
			return expanse.employeeId;
		});
	}

	private mapExpensePercentage(expanse, sum = 0) {
		const percentage = (parseInt(expanse.duration, 10) * 100) / sum;
		// A group whose durations add up to 0 divides 0 by 0, and a duration that is not a number gives NaN: report 0.
		expanse.duration_percentage = Number.isFinite(percentage) ? percentage : 0;
		return expanse;
	}

	private getDurationSum(expenses) {
		return expenses.reduce((iteratee: any, log: any) => {
			// A duration that is not a number (null, '') must not turn the whole group's sum into NaN: skip it.
			const duration = parseInt(log.duration, 10);
			return Number.isFinite(duration) ? iteratee + duration : iteratee;
		}, 0);
	}
}
