/**
 * The tokens project costing exchanges data with other modules through; the shape behind each is in `@gauzy/contracts`.
 * Every port is optional: a consumer injects it with `@Optional()`, and works without the module that would bind it.
 *
 * The guards the core time tracking and task code calls are declared by that code, tokens and shapes; they are exported
 * from here again so that a module that works with project costing finds them in one place.
 */

/** Sends timesheet portions and budgets for approval (`IProjectApprovals`). Unbound: the platform's own approvals. */
export const PROJECT_APPROVALS = Symbol('PROJECT_APPROVALS');

/** What an employee costs per hour by payroll (`IProjectCostRateSource`). */
export const PROJECT_COST_RATE_SOURCE = Symbol('PROJECT_COST_RATE_SOURCE');

/** The rate cards of this plugin, for others to read (`IProjectRateCards`). */
export const PROJECT_RATE_CARDS = Symbol('PROJECT_RATE_CARDS');

/** The sales orders a project carries out (`IProjectSalesOrders`). */
export const PROJECT_SALES_ORDERS = Symbol('PROJECT_SALES_ORDERS');

/** What was ordered and billed for a project (`IProjectPurchases`). */
export const PROJECT_PURCHASES = Symbol('PROJECT_PURCHASES');

/** The stock issued to a project (`IProjectStockIssues`). */
export const PROJECT_STOCK_ISSUES = Symbol('PROJECT_STOCK_ISSUES');

/** What the ledger posted on a project (`IProjectLedgerActuals`). */
export const PROJECT_LEDGER_ACTUALS = Symbol('PROJECT_LEDGER_ACTUALS');

/** The accounting budgets kept on projects (`IProjectAccountingBudgets`). */
export const PROJECT_ACCOUNTING_BUDGETS = Symbol('PROJECT_ACCOUNTING_BUDGETS');

/** The overtime approved for an employee and day (`IProjectOvertimeFacts`). */
export const PROJECT_OVERTIME_FACTS = Symbol('PROJECT_OVERTIME_FACTS');

/** Drafts of templates and updates by the assistant (`IProjectAssistant`). */
export const PROJECT_ASSISTANT = Symbol('PROJECT_ASSISTANT');

/** What is left of a project's budget, for others to read (`IProjectBudgetAvailabilityReader`). */
export const PROJECT_BUDGET_AVAILABILITY = Symbol('PROJECT_BUDGET_AVAILABILITY');

export { TASK_WRITE_GUARD, TIME_LOG_WRITE_GUARD, TIMESHEET_APPROVAL_ROUTER } from '@gauzy/core';
export type { ITaskWriteGuard, ITimeLogWriteGuard, ITimesheetApprovalRouter } from '@gauzy/core';
