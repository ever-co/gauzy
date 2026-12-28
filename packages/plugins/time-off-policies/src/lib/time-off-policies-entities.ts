import { TimeOffAccrualLine } from './accrual/time-off-accrual-line.entity';
import { TimeOffAssignmentRule } from './assignments/time-off-assignment-rule.entity';
import { TimeOffPolicyAssignment } from './assignments/time-off-policy-assignment.entity';
import { TimeOffLedgerEntry } from './ledger/time-off-ledger-entry.entity';

/**
 * The entities of the plugin, a referenced one before the ones that name it: a tenant import writes the rows of the
 * exported ones in this order, and finds the row a reference names only when it was written before.
 */
export const TIME_OFF_POLICIES_ENTITIES = [
	TimeOffLedgerEntry,
	TimeOffAssignmentRule,
	TimeOffPolicyAssignment,
	TimeOffAccrualLine
];
