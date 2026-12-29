/**
 * The sensitive columns of the HR record: each one names the permission a caller needs to see it, so it leaves every
 * answer for a caller without that permission, and each is blank in an export archive, which can say neither whose
 * data it holds nor who read it. The columns beside them stay readable.
 */
// The core barrel boots the whole application graph; the entities need its decorators only.
jest.mock('@gauzy/core', () => jest.requireActual('../testing/hr-core-stand-in').hrCoreStandIn());

import 'reflect-metadata';
import { getMetadataArgsStorage } from 'typeorm';
import { DELETED_KEY } from '@gauzy/core';
import {
	EmployeeEducation,
	EmployeeEmergencyContact,
	EmployeeExternalId,
	EmployeeHrProfile,
	EmployeePersonalDetail,
	EmployeePreviousEmployment,
	HR_LIFECYCLE_ENTITIES
} from './index';

type EntityClass = new () => object;
type Redaction = typeof import('@gauzy/core/src/lib/export-import/export-redact.decorator');
type Visibility = typeof import('@gauzy/core/src/lib/api/visibility-metadata');

const { getExportRedactedProperties, redactForExport } = jest.requireActual<Redaction>(
	'@gauzy/core/src/lib/export-import/export-redact.decorator'
);
const { collectVisibleWithFields } = jest.requireActual<Visibility>('@gauzy/core/src/lib/api/visibility-metadata');

const PERSONAL = 'HR_PERSONAL_DATA_VIEW';

/** Every sensitive column, by entity, with the permission that shows it. */
const SENSITIVE: Record<string, Record<string, string>> = {
	EmployeeHrProfile: { payMethod: 'HR_BANK_DETAILS_VIEW' },
	EmployeePersonalDetail: {
		salutation: PERSONAL,
		legalFirstName: PERSONAL,
		legalMiddleName: PERSONAL,
		legalLastName: PERSONAL,
		preferredName: PERSONAL,
		birthDate: PERSONAL,
		gender: PERSONAL,
		maritalStatus: PERSONAL,
		nationalities: PERSONAL,
		bloodGroup: PERSONAL,
		personalEmail: PERSONAL
	},
	EmployeeEmergencyContact: { name: PERSONAL, relation: PERSONAL, phones: PERSONAL, email: PERSONAL },
	EmployeeEducation: {
		institution: PERSONAL,
		qualification: PERSONAL,
		fieldOfStudy: PERSONAL,
		startedOn: PERSONAL,
		endedOn: PERSONAL
	},
	EmployeePreviousEmployment: {
		employer: PERSONAL,
		role: PERSONAL,
		startedOn: PERSONAL,
		endedOn: PERSONAL,
		leavingReason: PERSONAL
	},
	EmployeeExternalId: { value: PERSONAL }
};

/** The columns of an entity that tell where the row belongs, not something about the person. */
const PLACEMENT_COLUMNS = ['employeeId', 'position', 'candidateEducationId', 'candidateExperienceId', 'system'];

/**
 * The column MySQL computes from the row's id and deletion date for the unique rules, which the entities declare under
 * `DB_TYPE=mysql` only. Named, not left out as any generated column, because one could be computed from personal data.
 */
const KEY_COLUMNS = [DELETED_KEY.name];

const ENTITIES = [...HR_LIFECYCLE_ENTITIES] as unknown as EntityClass[];

function ownColumns(entity: EntityClass): string[] {
	return getMetadataArgsStorage()
		.columns.filter((column) => column.target === entity)
		.map((column) => column.propertyName);
}

function visiblePermissions(entity: EntityClass): Record<string, string> {
	const fields = collectVisibleWithFields(entity);
	return Object.fromEntries(fields.map((field) => [field.property, String(field.permission)]));
}

describe('the sensitive columns of the HR record', () => {
	it.each(ENTITIES.map((entity) => [entity.name, entity] as const))(
		'%s shows each sensitive column to holders of its permission only',
		(name, entity) => {
			expect(visiblePermissions(entity)).toEqual(SENSITIVE[name] ?? {});
		}
	);

	it.each(ENTITIES.map((entity) => [entity.name, entity] as const))(
		'%s leaves the same columns blank in an export archive',
		(name, entity) => {
			const sensitive = SENSITIVE[name] ?? {};
			expect([...getExportRedactedProperties(entity).keys()].sort()).toEqual(Object.keys(sensitive).sort());

			const columns = ownColumns(entity);
			const row = Object.assign(
				new entity(),
				Object.fromEntries(columns.map((column) => [column, `a ${column}`]))
			);
			const exported = redactForExport(entity, row);
			for (const column of columns) {
				expect({ column, value: exported[column] }).toEqual({
					column,
					value: column in sensitive ? '' : `a ${column}`
				});
			}
		}
	);

	it('marks every column of the personal tables that is neither the place of the row nor a key', () => {
		const personalTables = [
			EmployeePersonalDetail,
			EmployeeEmergencyContact,
			EmployeeEducation,
			EmployeePreviousEmployment,
			EmployeeExternalId
		] as unknown as EntityClass[];
		for (const entity of personalTables) {
			const unmarked = ownColumns(entity).filter(
				(column) =>
					!(column in visiblePermissions(entity)) && ![...PLACEMENT_COLUMNS, ...KEY_COLUMNS].includes(column)
			);
			expect({ entity: entity.name, unmarked }).toEqual({ entity: entity.name, unmarked: [] });
		}
	});

	it('keeps every sensitive column nullable, so a row an archive carries without them can be imported', () => {
		for (const entity of ENTITIES) {
			const required = getMetadataArgsStorage()
				.columns.filter((column) => column.target === entity && column.options.nullable !== true)
				.map((column) => column.propertyName);
			const sensitive = Object.keys(SENSITIVE[entity.name] ?? {});
			expect({ entity: entity.name, required: required.filter((column) => sensitive.includes(column)) }).toEqual({
				entity: entity.name,
				required: []
			});
		}
	});

	it('leaves the HR dates and placement of a profile readable for whoever may read HR records', () => {
		const marked = Object.keys(visiblePermissions(EmployeeHrProfile as unknown as EntityClass));
		expect(marked).toEqual(['payMethod']);
	});
});
