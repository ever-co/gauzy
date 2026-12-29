import { MigrationInterface, QueryRunner } from 'typeorm';
import { MigrationForeignKeySpec } from '@gauzy/core';
import { startTimeOffPoliciesMigration } from '../time-off-policies-migration-start';
import {
	createTablesIfMissing,
	DATE,
	dropTables,
	INTEGER,
	ITimeOffTable,
	JSON_DATA,
	QUANTITY,
	TEXT,
	UUID,
	varchar
} from '../time-off-policies-tables';

/** What a balance is made of goes with the balance, as the deductions of the core module do. */
function balanceKey(table: string): MigrationForeignKeySpec {
	return { name: `FK_${table}_balance`, column: 'balanceId', references: 'time_off_balance', onDelete: 'CASCADE' };
}

/**
 * Every movement of a balance, only ever added to. The employee and the policy are those of the balance, kept here for
 * the ledger report. A key is spent for good, on a deleted row too, so its rule covers every row; every row belongs to
 * a tenant (null-exempt: tenantId).
 */
export const TIME_OFF_LEDGER_ENTRY_TABLE: ITimeOffTable = {
	name: 'time_off_ledger_entry',
	columns: [
		{ name: 'balanceId', type: UUID },
		{ name: 'employeeId', type: UUID },
		{ name: 'policyId', type: UUID },
		{ name: 'kind', type: varchar(24) },
		{ name: 'amount', type: QUANTITY },
		{ name: 'effectiveDate', type: DATE },
		{ name: 'sourceType', type: varchar(32), nullable: true },
		{ name: 'sourceId', type: UUID, nullable: true },
		{ name: 'derivation', type: JSON_DATA, nullable: true },
		{ name: 'reversalOfId', type: UUID, nullable: true },
		{ name: 'actorType', type: varchar(8) },
		{ name: 'actorId', type: UUID, nullable: true },
		{ name: 'idempotencyKey', type: varchar(160) }
	],
	indexes: [
		{ name: 'UQ_time_off_ledger_entry_tenant_key', columns: ['tenantId', 'idempotencyKey'], unique: true },
		{ name: 'IDX_time_off_ledger_entry_balance_date', columns: ['balanceId', 'effectiveDate'] },
		{
			name: 'IDX_time_off_ledger_entry_org_kind_date',
			columns: ['organizationId', 'kind', 'effectiveDate']
		}
	],
	foreignKeys: [balanceKey('time_off_ledger_entry')]
};

/** Named rules that give policies; their criteria are rows of the platform's rules. */
export const TIME_OFF_ASSIGNMENT_RULE_TABLE: ITimeOffTable = {
	name: 'time_off_assignment_rule',
	columns: [
		{ name: 'name', type: varchar(255) },
		{ name: 'priority', type: INTEGER },
		{ name: 'policies', type: JSON_DATA },
		{ name: 'effectiveFrom', type: DATE }
	],
	indexes: [{ name: 'IDX_time_off_assignment_rule_org_priority', columns: ['organizationId', 'priority'] }],
	foreignKeys: []
};

/**
 * Dated assignments of a policy to an employee. An open one holds the live key of its employee and policy, so there is
 * at most one; an ended one holds none and stays out of the rule (null-exempt: liveKey), on every database alike.
 * Every row belongs to a tenant (null-exempt: tenantId).
 */
export const TIME_OFF_POLICY_ASSIGNMENT_TABLE: ITimeOffTable = {
	name: 'time_off_policy_assignment',
	columns: [
		{ name: 'employeeId', type: UUID },
		{ name: 'policyId', type: UUID },
		{ name: 'ruleId', type: UUID, nullable: true },
		{ name: 'startDate', type: DATE },
		{ name: 'endDate', type: DATE, nullable: true },
		{ name: 'entitlementOverride', type: QUANTITY, nullable: true },
		{ name: 'source', type: varchar(8) },
		{ name: 'liveKey', type: varchar(80), nullable: true }
	],
	indexes: [
		{ name: 'UQ_time_off_policy_assignment_tenant_live', columns: ['tenantId', 'liveKey'], unique: true },
		{ name: 'IDX_time_off_policy_assignment_policy_start', columns: ['policyId', 'startDate'] },
		{ name: 'IDX_time_off_policy_assignment_employee', columns: ['employeeId'] },
		{ name: 'IDX_time_off_policy_assignment_rule', columns: ['ruleId'] }
	],
	foreignKeys: [
		{
			name: 'FK_time_off_policy_assignment_employee',
			column: 'employeeId',
			references: 'employee',
			onDelete: 'CASCADE'
		},
		{
			name: 'FK_time_off_policy_assignment_policy',
			column: 'policyId',
			references: 'time_off_policy',
			onDelete: 'CASCADE'
		},
		{
			name: 'FK_time_off_policy_assignment_rule',
			column: 'ruleId',
			references: 'time_off_assignment_rule',
			onDelete: 'SET NULL'
		}
	]
};

/** The accrual schedule of a balance: a period is planned, and granted, once. */
export const TIME_OFF_ACCRUAL_LINE_TABLE: ITimeOffTable = {
	name: 'time_off_accrual_line',
	columns: [
		{ name: 'balanceId', type: UUID },
		{ name: 'employeeId', type: UUID },
		{ name: 'policyId', type: UUID },
		{ name: 'periodFrom', type: DATE },
		{ name: 'periodTo', type: DATE },
		{ name: 'dueDate', type: DATE },
		{ name: 'amount', type: QUANTITY },
		{ name: 'status', type: varchar(12) },
		{ name: 'source', type: varchar(12) },
		{ name: 'failureReason', type: TEXT, nullable: true },
		{ name: 'ledgerEntryId', type: UUID, nullable: true },
		{ name: 'jobExecutionId', type: UUID, nullable: true },
		{ name: 'operationId', type: UUID, nullable: true }
	],
	indexes: [
		{ name: 'UQ_time_off_accrual_line_balance_period', columns: ['balanceId', 'periodFrom'], unique: true },
		{ name: 'IDX_time_off_accrual_line_org_status_due', columns: ['organizationId', 'status', 'dueDate'] }
	],
	foreignKeys: [balanceKey('time_off_accrual_line')]
};

/** In creation order: a table comes after the tables its foreign keys name. */
export const TIME_OFF_LEDGER_AND_ACCRUAL_TABLES: readonly ITimeOffTable[] = [
	TIME_OFF_LEDGER_ENTRY_TABLE,
	TIME_OFF_ASSIGNMENT_RULE_TABLE,
	TIME_OFF_POLICY_ASSIGNMENT_TABLE,
	TIME_OFF_ACCRUAL_LINE_TABLE
];

/**
 * Creates the ledger of time-off balances, the dated policy assignments with the rules that create them, and the
 * accrual schedules. The four tables start empty and stay so until a tenant switches the feature on; no existing
 * policy, balance, request or membership changes.
 */
export class CreateTimeOffLedgerAndAccrualTables1791000097100 implements MigrationInterface {
	name = 'CreateTimeOffLedgerAndAccrualTables1791000097100';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await startTimeOffPoliciesMigration(queryRunner);
		await createTablesIfMissing(queryRunner, TIME_OFF_LEDGER_AND_ACCRUAL_TABLES);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await startTimeOffPoliciesMigration(queryRunner);
		await dropTables(queryRunner, TIME_OFF_LEDGER_AND_ACCRUAL_TABLES);
	}
}
