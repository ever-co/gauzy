import { EmployeeKindEnum, IPagination, ISplitExpenseOutput } from '@gauzy/contracts';
import { IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { EmployeeService } from '../../../employee/employee.service';
import { ExpenseService } from '../../expense.service';
import { Expense } from '../../expense.entity';
import { FindSplitExpenseQuery } from '../expense.find-split-expense.query';
import { parseFindOptionsRelations } from '../../../core/utils';

/**
 * Finds the split expense for a given organization.
 *
 * 1. Find all expenses for organization which have splitExpense = true & all for the employee. A line of an expense
 *    claim is among them once it is approved, as in every read of the expense service.
 * 2. Find all employees of the organization (TODO: No. of employees CURRENTLY in the organization?)
 * 3. Divide the value of the expense found in 1 to the no. of employees found in 2 to 'split' the expense equally for all employees.
 */
@QueryHandler(FindSplitExpenseQuery)
export class FindSplitExpenseHandler
	implements IQueryHandler<FindSplitExpenseQuery> {
	constructor(
		private readonly expenseService: ExpenseService,
		private readonly employeeService: EmployeeService
	) {}

	public async execute(
		query: FindSplitExpenseQuery
	): Promise<IPagination<ISplitExpenseOutput>> {
		const {
			findInput: { relations, filterDate, employeeId }
		} = query;

		const employee = await this.employeeService.findOneByOptions({
			where: {
				id: employeeId
			},
			relations: ['organization']
		});

		// An agent employee takes no share of a split expense (they are divided among people only): it gets
		// its own expenses that are not split, and no share of the organization's.
		if (employee.kind === EmployeeKindEnum.AGENT) {
			const own = await this.expenseService.findAllExpenses(
				{
					where: { employee: { id: employeeId } },
					relations: parseFindOptionsRelations(relations)
				},
				filterDate
			);
			const items = own.items.filter((expense) => !expense.splitExpense);
			return { items, total: items.length };
		}

		//1. Find all expenses for organization which have splitExpense = true & all for the employee
		const { items, total } = await this.expenseService.findAllExpenses(
			{
				where: [
					{
						organizationId: employee.organization.id,
						splitExpense: true
					},
					{
						employee: {
							id: employeeId
						}
					}
				],
				relations: parseFindOptionsRelations(relations)
			},
			filterDate
		);

		//2. Find all employees of the organization: people only, an agent employee takes no share of an expense
		const orgEmployees = await this.employeeService.findAll({
			where: {
				organizationId: employee.organization.id,
				kind: EmployeeKindEnum.HUMAN
			}
		});

		//3. Divide the value of the expense found in 1 to the no. of employees found in 2.
		const splitItems = items.map((e) =>
			e.splitExpense
				? {
						...withoutClaimColumns(e),
						amount: +(
							e.amount /
							(orgEmployees.total !== 0 ? orgEmployees.total : 1)
						).toFixed(2),
						originalValue: +e.amount,
						employeeCount: orgEmployees.total
				  }
				: e
		);

		return { items: splitItems, total };
	}
}

/**
 * A copy of an expense without the columns an expense claim writes. The entity leaves them out of every answer, which a
 * plain copy of its members would not.
 */
function withoutClaimColumns(expense: Expense): Omit<Expense, 'approvalState' | 'source' | 'expenseClaimId'> {
	const answered = { ...expense };
	delete answered.approvalState;
	delete answered.source;
	delete answered.expenseClaimId;
	return answered;
}
