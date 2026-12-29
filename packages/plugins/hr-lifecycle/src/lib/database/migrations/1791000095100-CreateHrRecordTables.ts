import { MigrationInterface, QueryRunner } from 'typeorm';
import { MigrationForeignKeySpec } from '@gauzy/core';
import { startHrLifecycleMigration } from '../hr-lifecycle-migration-start';
import {
	BOOLEAN,
	createTablesIfMissing,
	DATE,
	dropTables,
	FALSE_DEFAULT,
	IHrTableColumn,
	IHrTableSpec,
	INTEGER,
	JSON_DATA,
	numberDefault,
	UUID,
	varchar
} from '../hr-lifecycle-tables';

const EMPLOYEE_ID: IHrTableColumn = { name: 'employeeId', type: UUID };

/** The order of an employee's entries, the first one first. */
const POSITION: IHrTableColumn = { name: 'position', type: INTEGER, default: numberDefault(0) };

/** Deleting an employee deletes what the table keeps about them. */
function employeeKey(table: string): MigrationForeignKeySpec {
	return { name: `FK_${table}_employee`, column: 'employeeId', references: 'employee', onDelete: 'CASCADE' };
}

/**
 * A place where people work. Its address is a row of the address book. Every branch belongs to an organization
 * (null-exempt: organizationId), and one without a code stays out of the code rule (null-exempt: code).
 */
export const ORGANIZATION_BRANCH_TABLE: IHrTableSpec = {
	name: 'organization_branch',
	columns: [
		{ name: 'name', type: varchar(255) },
		{ name: 'code', type: varchar(32), nullable: true },
		{ name: 'timeZone', type: varchar(64), nullable: true }
	],
	liveUniques: [
		{
			name: 'UQ_organization_branch_org_code',
			columns: ['organizationId', 'code'],
			exemptWhenNull: ['code']
		}
	]
};

/** The HR facts of an employee, one row each. */
export const EMPLOYEE_HR_PROFILE_TABLE: IHrTableSpec = {
	name: 'employee_hr_profile',
	columns: [
		EMPLOYEE_ID,
		{ name: 'branchId', type: UUID, nullable: true },
		{ name: 'probationEndDate', type: DATE, nullable: true },
		{ name: 'confirmationDate', type: DATE, nullable: true },
		{ name: 'contractEndDate', type: DATE, nullable: true },
		{ name: 'retirementDate', type: DATE, nullable: true },
		{ name: 'noticePeriodDays', type: INTEGER, nullable: true },
		{ name: 'payMethod', type: varchar(16), nullable: true },
		{ name: 'hrMailPreference', type: varchar(16), nullable: true },
		{ name: 'birthdayShared', type: BOOLEAN, nullable: true },
		{ name: 'dailySummary', type: BOOLEAN, default: FALSE_DEFAULT },
		{ name: 'hrPath', type: varchar(2048), nullable: true },
		{ name: 'version', type: INTEGER, default: numberDefault(1) }
	],
	indexes: [
		{ name: 'IDX_employee_hr_profile_org_branch', columns: ['organizationId', 'branchId'] },
		{ name: 'IDX_employee_hr_profile_path', columns: ['hrPath'], mysqlPrefixLength: 512 },
		{ name: 'IDX_employee_hr_profile_probation_end', columns: ['probationEndDate'] },
		{ name: 'IDX_employee_hr_profile_contract_end', columns: ['contractEndDate'] }
	],
	liveUniques: [{ name: 'UQ_employee_hr_profile_employee', columns: ['employeeId'] }],
	foreignKeys: [
		employeeKey('employee_hr_profile'),
		{
			name: 'FK_employee_hr_profile_branch',
			column: 'branchId',
			references: 'organization_branch',
			onDelete: 'SET NULL'
		}
	]
};

/**
 * The sensitive personal details of an employee, one row each. Every detail takes a null: an archive leaves them
 * out, and an employee whose data is anonymized keeps an empty row.
 */
export const EMPLOYEE_PERSONAL_DETAIL_TABLE: IHrTableSpec = {
	name: 'employee_personal_detail',
	columns: [
		EMPLOYEE_ID,
		{ name: 'salutation', type: varchar(120), nullable: true },
		{ name: 'legalFirstName', type: varchar(120), nullable: true },
		{ name: 'legalMiddleName', type: varchar(120), nullable: true },
		{ name: 'legalLastName', type: varchar(120), nullable: true },
		{ name: 'preferredName', type: varchar(120), nullable: true },
		{ name: 'birthDate', type: DATE, nullable: true },
		{ name: 'gender', type: varchar(32), nullable: true },
		{ name: 'maritalStatus', type: varchar(24), nullable: true },
		{ name: 'nationalities', type: JSON_DATA, nullable: true },
		{ name: 'bloodGroup', type: varchar(8), nullable: true },
		{ name: 'personalEmail', type: varchar(255), nullable: true }
	],
	indexes: [{ name: 'IDX_employee_personal_detail_org_birth_date', columns: ['organizationId', 'birthDate'] }],
	liveUniques: [{ name: 'UQ_employee_personal_detail_employee', columns: ['employeeId'] }],
	foreignKeys: [employeeKey('employee_personal_detail')]
};

/** Whom to call in an emergency; the first by position is the primary contact. */
export const EMPLOYEE_EMERGENCY_CONTACT_TABLE: IHrTableSpec = {
	name: 'employee_emergency_contact',
	columns: [
		EMPLOYEE_ID,
		POSITION,
		{ name: 'name', type: varchar(255), nullable: true },
		{ name: 'relation', type: varchar(64), nullable: true },
		{ name: 'phones', type: JSON_DATA, nullable: true },
		{ name: 'email', type: varchar(255), nullable: true }
	],
	indexes: [{ name: 'IDX_employee_emergency_contact_employee', columns: ['employeeId'] }],
	foreignKeys: [employeeKey('employee_emergency_contact')]
};

/** `candidateEducationId` names the candidate's entry a row was copied from; the copy outlives the candidate. */
export const EMPLOYEE_EDUCATION_TABLE: IHrTableSpec = {
	name: 'employee_education',
	columns: [
		EMPLOYEE_ID,
		POSITION,
		{ name: 'institution', type: varchar(255), nullable: true },
		{ name: 'qualification', type: varchar(255), nullable: true },
		{ name: 'fieldOfStudy', type: varchar(255), nullable: true },
		{ name: 'startedOn', type: DATE, nullable: true },
		{ name: 'endedOn', type: DATE, nullable: true },
		{ name: 'candidateEducationId', type: UUID, nullable: true }
	],
	indexes: [{ name: 'IDX_employee_education_employee', columns: ['employeeId'] }],
	foreignKeys: [employeeKey('employee_education')]
};

/** `candidateExperienceId` names the candidate's entry a row was copied from; the copy outlives the candidate. */
export const EMPLOYEE_PREVIOUS_EMPLOYMENT_TABLE: IHrTableSpec = {
	name: 'employee_previous_employment',
	columns: [
		EMPLOYEE_ID,
		POSITION,
		{ name: 'employer', type: varchar(255), nullable: true },
		{ name: 'role', type: varchar(255), nullable: true },
		{ name: 'startedOn', type: DATE, nullable: true },
		{ name: 'endedOn', type: DATE, nullable: true },
		{ name: 'leavingReason', type: varchar(255), nullable: true },
		{ name: 'candidateExperienceId', type: UUID, nullable: true }
	],
	indexes: [{ name: 'IDX_employee_previous_employment_employee', columns: ['employeeId'] }],
	foreignKeys: [employeeKey('employee_previous_employment')]
};

/**
 * The identifiers of an employee in systems no integration maps: one identifier of a system belongs to one employee
 * of the tenant. Every row belongs to a tenant (null-exempt: tenantId), and a row whose value an import left out
 * stays out of the rule (null-exempt: value).
 */
export const EMPLOYEE_EXTERNAL_ID_TABLE: IHrTableSpec = {
	name: 'employee_external_id',
	columns: [
		EMPLOYEE_ID,
		{ name: 'system', type: varchar(32) },
		{ name: 'value', type: varchar(255), nullable: true }
	],
	indexes: [{ name: 'IDX_employee_external_id_employee', columns: ['employeeId'] }],
	liveUniques: [
		{
			name: 'UQ_employee_external_id_tenant_system_value',
			columns: ['tenantId', 'system', 'value'],
			exemptWhenNull: ['value']
		}
	],
	foreignKeys: [employeeKey('employee_external_id')]
};

/** An audience of employees; the conditions of a rule-based one are rows of the platform's rules. */
export const EMPLOYEE_GROUP_TABLE: IHrTableSpec = {
	name: 'employee_group',
	columns: [
		{ name: 'name', type: varchar(255) },
		{ name: 'kind', type: varchar(16) }
	]
};

export const EMPLOYEE_GROUP_MEMBER_TABLE: IHrTableSpec = {
	name: 'employee_group_member',
	columns: [{ name: 'groupId', type: UUID }, EMPLOYEE_ID, { name: 'source', type: varchar(16) }],
	indexes: [{ name: 'IDX_employee_group_member_employee', columns: ['employeeId'] }],
	liveUniques: [{ name: 'UQ_employee_group_member_group_employee', columns: ['groupId', 'employeeId'] }],
	foreignKeys: [
		{
			name: 'FK_employee_group_member_group',
			column: 'groupId',
			references: 'employee_group',
			onDelete: 'CASCADE'
		},
		employeeKey('employee_group_member')
	]
};

/**
 * Who approves what for whom: one approver per kind named on an employee, and an ordered list per kind on a
 * department. A row names one of the two, so it stays out of the other's rule (null-exempt: employeeId, null-exempt:
 * organizationDepartmentId).
 */
export const HR_APPROVER_TABLE: IHrTableSpec = {
	name: 'hr_approver',
	columns: [
		{ name: 'kind', type: varchar(24) },
		{ name: 'employeeId', type: UUID, nullable: true },
		{ name: 'organizationDepartmentId', type: UUID, nullable: true },
		{ name: 'approverEmployeeId', type: UUID },
		POSITION
	],
	indexes: [{ name: 'IDX_hr_approver_approver', columns: ['approverEmployeeId'] }],
	liveUniques: [
		{
			name: 'UQ_hr_approver_kind_employee',
			columns: ['kind', 'employeeId'],
			exemptWhenNull: ['employeeId']
		},
		{
			name: 'UQ_hr_approver_kind_department_approver',
			columns: ['kind', 'organizationDepartmentId', 'approverEmployeeId'],
			exemptWhenNull: ['organizationDepartmentId']
		}
	],
	foreignKeys: [
		employeeKey('hr_approver'),
		{
			name: 'FK_hr_approver_department',
			column: 'organizationDepartmentId',
			references: 'organization_department',
			onDelete: 'CASCADE'
		},
		{
			name: 'FK_hr_approver_approver',
			column: 'approverEmployeeId',
			references: 'employee',
			onDelete: 'CASCADE'
		}
	]
};

/** The skills a position asks for, with the least proficiency it accepts. */
export const HR_POSITION_SKILL_TABLE: IHrTableSpec = {
	name: 'hr_position_skill',
	columns: [
		{ name: 'organizationPositionId', type: UUID },
		{ name: 'skillId', type: UUID },
		{ name: 'minProficiency', type: INTEGER }
	],
	indexes: [{ name: 'IDX_hr_position_skill_skill', columns: ['skillId'] }],
	liveUniques: [{ name: 'UQ_hr_position_skill_position_skill', columns: ['organizationPositionId', 'skillId'] }],
	foreignKeys: [
		{
			name: 'FK_hr_position_skill_position',
			column: 'organizationPositionId',
			references: 'organization_position',
			onDelete: 'CASCADE'
		},
		{ name: 'FK_hr_position_skill_skill', column: 'skillId', references: 'skill', onDelete: 'CASCADE' }
	]
};

/** Every rating of an employee's skill stays: the latest by date is the current one. */
export const EMPLOYEE_SKILL_RATING_TABLE: IHrTableSpec = {
	name: 'employee_skill_rating',
	columns: [
		EMPLOYEE_ID,
		{ name: 'skillId', type: UUID },
		{ name: 'proficiency', type: INTEGER },
		{ name: 'evaluatedOn', type: DATE },
		{ name: 'evaluatorId', type: UUID, nullable: true },
		{ name: 'source', type: varchar(16) }
	],
	indexes: [
		{
			name: 'IDX_employee_skill_rating_employee_skill_date',
			columns: ['employeeId', 'skillId', 'evaluatedOn']
		},
		{ name: 'IDX_employee_skill_rating_skill', columns: ['skillId'] },
		{ name: 'IDX_employee_skill_rating_evaluator', columns: ['evaluatorId'] }
	],
	foreignKeys: [
		employeeKey('employee_skill_rating'),
		{ name: 'FK_employee_skill_rating_skill', column: 'skillId', references: 'skill', onDelete: 'CASCADE' },
		{
			name: 'FK_employee_skill_rating_evaluator',
			column: 'evaluatorId',
			references: 'employee',
			onDelete: 'SET NULL'
		}
	]
};

/** The tables of the HR record, each after the tables its foreign keys name. */
export const HR_RECORD_TABLES: readonly IHrTableSpec[] = [
	ORGANIZATION_BRANCH_TABLE,
	EMPLOYEE_HR_PROFILE_TABLE,
	EMPLOYEE_PERSONAL_DETAIL_TABLE,
	EMPLOYEE_EMERGENCY_CONTACT_TABLE,
	EMPLOYEE_EDUCATION_TABLE,
	EMPLOYEE_PREVIOUS_EMPLOYMENT_TABLE,
	EMPLOYEE_EXTERNAL_ID_TABLE,
	EMPLOYEE_GROUP_TABLE,
	EMPLOYEE_GROUP_MEMBER_TABLE,
	HR_APPROVER_TABLE,
	HR_POSITION_SKILL_TABLE,
	EMPLOYEE_SKILL_RATING_TABLE
];

/**
 * Creates the tables of the HR record: branches, the HR profile and personal details of an employee, emergency
 * contacts, education, previous employment, external identifiers, groups and their members, approvers, the skills of
 * a position and skill ratings. They stay empty until a tenant switches the feature on, and no existing table
 * changes.
 */
export class CreateHrRecordTables1791000095100 implements MigrationInterface {
	name = 'CreateHrRecordTables1791000095100';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await startHrLifecycleMigration(queryRunner);
		await createTablesIfMissing(queryRunner, HR_RECORD_TABLES);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await startHrLifecycleMigration(queryRunner);
		await dropTables(queryRunner, HR_RECORD_TABLES);
	}
}
