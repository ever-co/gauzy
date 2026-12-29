import { MikroOrmTimeOffAccrualLineRepository } from './accrual/repository/mikro-orm-time-off-accrual-line.repository';
import { TypeOrmTimeOffAccrualLineRepository } from './accrual/repository/type-orm-time-off-accrual-line.repository';
import { MikroOrmTimeOffAssignmentRuleRepository } from './assignments/repository/mikro-orm-time-off-assignment-rule.repository';
import { MikroOrmTimeOffPolicyAssignmentRepository } from './assignments/repository/mikro-orm-time-off-policy-assignment.repository';
import { TypeOrmTimeOffAssignmentRuleRepository } from './assignments/repository/type-orm-time-off-assignment-rule.repository';
import { TypeOrmTimeOffPolicyAssignmentRepository } from './assignments/repository/type-orm-time-off-policy-assignment.repository';
import { MikroOrmTimeOffLedgerEntryRepository } from './ledger/repository/mikro-orm-time-off-ledger-entry.repository';
import { TypeOrmTimeOffLedgerEntryRepository } from './ledger/repository/type-orm-time-off-ledger-entry.repository';

/** The TypeORM and the MikroORM repository of each entity of the plugin. */
export const TIME_OFF_POLICIES_REPOSITORIES = [
	TypeOrmTimeOffLedgerEntryRepository,
	MikroOrmTimeOffLedgerEntryRepository,
	TypeOrmTimeOffAssignmentRuleRepository,
	MikroOrmTimeOffAssignmentRuleRepository,
	TypeOrmTimeOffPolicyAssignmentRepository,
	MikroOrmTimeOffPolicyAssignmentRepository,
	TypeOrmTimeOffAccrualLineRepository,
	MikroOrmTimeOffAccrualLineRepository
];
