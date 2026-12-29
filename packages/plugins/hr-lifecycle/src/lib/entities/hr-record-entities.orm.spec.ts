/**
 * The entities of the HR record under both ORMs, on the SQLite database their migration creates: each maps its table
 * with the same columns, nullability, delete rules and indexes, and the repositories of one ORM read back what the
 * repositories of the other wrote.
 *
 * Under `DB_ORM=mikro-orm` the platform runs both ORMs on one database, so the entities are loaded that way, which
 * registers the metadata of both. The entities map their columns and unique rules for the database `DB_TYPE` names, so
 * it names SQLite here, whatever the shell has set.
 */
const previousOrm = process.env['DB_ORM'];
const previousType = process.env['DB_TYPE'];
process.env['DB_ORM'] = 'mikro-orm';
process.env['DB_TYPE'] = 'better-sqlite3';

jest.mock('@gauzy/core', () => jest.requireActual('../testing/hr-core-stand-in').hrCoreStandIn());

import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BetterSqliteDriver } from '@mikro-orm/better-sqlite';
import {
	EntityCaseNamingStrategy,
	EntityMetadata as MikroOrmEntityMetadata,
	MikroORM,
	ReferenceKind
} from '@mikro-orm/core';
import { DataSource, EntityMetadata as TypeOrmEntityMetadata, Repository } from 'typeorm';
import {
	EmployeeExternalIdSystemEnum,
	EmployeeGroupKindEnum,
	EmployeeGroupMemberSourceEnum,
	EmployeePayMethodEnum,
	HrApproverKindEnum,
	HrMailPreferenceEnum,
	SkillRatingSourceEnum
} from '@gauzy/contracts';
import { Employee, OrganizationDepartment, OrganizationPosition, Skill } from '@gauzy/core';
import { createNewMikroOrmEntity } from '@gauzy/core/src/lib/core/crud/mikro-orm-insert.helper';
import { IHrTableSpec, tableIndexes } from '../database/hr-lifecycle-tables';
import { HR_RECORD_TABLES } from '../database/migrations/1791000095100-CreateHrRecordTables';
import * as repositories from '../repositories';
import { ACME, createPlatformTables, runTableMigration } from '../testing/hr-record-database';
import { HR_LIFECYCLE_ENTITIES } from './index';

type EntityClass = new () => object;
type Row = Record<string, unknown>;

const CORE_ENTITIES = [Employee, OrganizationDepartment, OrganizationPosition, Skill] as unknown as EntityClass[];
const HR_ENTITIES = [...HR_LIFECYCLE_ENTITIES] as unknown as EntityClass[];

const BASE_COLUMNS = [
	'deletedAt',
	'createdAt',
	'updatedAt',
	'createdByUserId',
	'updatedByUserId',
	'deletedByUserId',
	'id',
	'isActive',
	'isArchived',
	'archivedAt',
	'tenantId',
	'organizationId'
];

/** What one ORM maps for an entity, in the terms of the migration's table. */
interface IMapping {
	/** Each own column, with whether it takes a null and, for a text column, its length. */
	columns: Record<string, { nullable: boolean; length?: number }>;
	/** Each reference, with its table and delete rule. */
	references: Record<string, string>;
	/** Each named index with its columns. */
	indexes: Record<string, string[]>;
}

const SCOPE = { tenantId: ACME.tenantId, organizationId: ACME.organizationId };
const EMPLOYEE_ID = ACME.employeeId;

/** One row of every entity, in the order of `HR_LIFECYCLE_ENTITIES`; `ids` holds the rows written before. */
function sampleRow(entity: string, ids: Record<string, string>): Row {
	const samples: Record<string, Row> = {
		OrganizationBranch: { name: 'Berlin', code: 'BER', timeZone: 'Europe/Berlin' },
		EmployeeHrProfile: {
			employeeId: EMPLOYEE_ID,
			branchId: ids['OrganizationBranch'],
			probationEndDate: '2027-03-31',
			confirmationDate: null,
			contractEndDate: '2028-12-31',
			retirementDate: null,
			noticePeriodDays: 30,
			payMethod: EmployeePayMethodEnum.BANK_TRANSFER,
			hrMailPreference: HrMailPreferenceEnum.WORK,
			birthdayShared: null,
			dailySummary: true,
			hrPath: `${ACME.managerId}/${EMPLOYEE_ID}`
		},
		EmployeePersonalDetail: {
			employeeId: EMPLOYEE_ID,
			legalFirstName: 'Alexandra',
			birthDate: '1990-02-28',
			nationalities: ['DE', 'FR'],
			bloodGroup: 'A+',
			personalEmail: 'alex@example.com'
		},
		EmployeeEmergencyContact: {
			employeeId: EMPLOYEE_ID,
			position: 1,
			name: 'Kim Doe',
			relation: 'Sister',
			phones: ['+49 30 1234567'],
			email: null
		},
		EmployeeEducation: {
			employeeId: EMPLOYEE_ID,
			position: 0,
			institution: 'Technical University',
			startedOn: '2008-10-01',
			endedOn: '2012-07-31',
			candidateEducationId: '7b000000-0000-4000-8000-000000000001'
		},
		EmployeePreviousEmployment: {
			employeeId: EMPLOYEE_ID,
			position: 0,
			employer: 'Bluebird Ltd',
			role: 'Analyst',
			startedOn: '2012-09-01',
			endedOn: null
		},
		EmployeeExternalId: {
			employeeId: EMPLOYEE_ID,
			system: EmployeeExternalIdSystemEnum.ATTENDANCE_DEVICE,
			value: '0042'
		},
		EmployeeGroup: { name: 'Works council', kind: EmployeeGroupKindEnum.STATIC },
		EmployeeGroupMember: {
			employeeId: EMPLOYEE_ID,
			groupId: ids['EmployeeGroup'],
			source: EmployeeGroupMemberSourceEnum.MANUAL
		},
		HrApprover: {
			kind: HrApproverKindEnum.TIME_OFF,
			organizationDepartmentId: ACME.departmentId,
			employeeId: null,
			approverEmployeeId: ACME.managerId,
			position: 2
		},
		HrPositionSkill: { organizationPositionId: ACME.positionId, skillId: ACME.skillId, minProficiency: 3 },
		EmployeeSkillRating: {
			employeeId: EMPLOYEE_ID,
			skillId: ACME.skillId,
			proficiency: 4,
			evaluatedOn: '2026-12-01',
			evaluatorId: ACME.managerId,
			source: SkillRatingSourceEnum.MANAGER
		}
	};
	return { ...SCOPE, ...samples[entity] };
}

/** The mapping the migration's table asks for. */
function migratedMapping(table: IHrTableSpec): IMapping {
	const columns: IMapping['columns'] = {};
	for (const column of table.columns) {
		const length = /^varchar\((\d+)\)$/.exec(column.type.sqlite);
		const nullable = column.nullable === true;
		columns[column.name] = length ? { nullable, length: Number(length[1]) } : { nullable };
	}
	const references = (table.foreignKeys ?? []).map((key) => [key.column, `${key.references} ${key.onDelete}`]);
	const baseIndexes = [`IDX_${table.name}_tenant`, `IDX_${table.name}_organization`];
	const statusIndexes = [`IDX_${table.name}_is_active`, `IDX_${table.name}_is_archived`];
	const own = tableIndexes('postgres', table).filter(
		(index) => ![...baseIndexes, ...statusIndexes].includes(index.name)
	);
	return {
		columns,
		references: Object.fromEntries(references),
		indexes: Object.fromEntries(own.map((index) => [index.name, [...index.columns]]))
	};
}

function typeOrmMapping(metadata: TypeOrmEntityMetadata): IMapping {
	const columns: IMapping['columns'] = {};
	for (const column of metadata.columns) {
		if (BASE_COLUMNS.includes(column.databaseName)) {
			continue;
		}
		const length = Number(column.length);
		const nullable = column.isNullable;
		columns[column.databaseName] = length > 0 ? { nullable, length } : { nullable };
	}
	const references = metadata.foreignKeys.map((key) => [
		key.columns[0].databaseName,
		`${key.referencedEntityMetadata.tableName} ${key.onDelete}`
	]);
	const indexes = metadata.indices.map((index) => [index.name, index.columns.map((column) => column.databaseName)]);
	return { columns, references: Object.fromEntries(references), indexes: Object.fromEntries(indexes) };
}

function mikroOrmMapping(metadata: MikroOrmEntityMetadata): IMapping {
	const columns: IMapping['columns'] = {};
	const references: IMapping['references'] = {};
	for (const property of Object.values(metadata.properties)) {
		const [column] = property.fieldNames ?? [];
		if (!column || BASE_COLUMNS.includes(column)) {
			continue;
		}
		if (property.kind === ReferenceKind.MANY_TO_ONE) {
			references[column] = `${property.targetMeta?.tableName} ${String(property.deleteRule).toUpperCase()}`;
		}
		// An id is text of 36 characters on SQLite, where neither the migration nor TypeORM states the length.
		const isId = property.kind === ReferenceKind.MANY_TO_ONE || property.type === 'uuid';
		const length = isId ? 0 : Number(property.length ?? 0);
		const nullable = property.nullable === true;
		// The id column beside a relation is the relation's own, mapped once more for reading: it adds no fact.
		columns[column] ??= length > 0 ? { nullable, length } : { nullable };
	}
	const indexes = metadata.indexes.map((index) => [String(index.name), [index.properties].flat().map(String)]);
	return { columns, references, indexes: Object.fromEntries(indexes) };
}

/** What a saved row reads back as, in the columns of the sample. */
function pick(row: object, sample: Row): Row {
	return Object.fromEntries(Object.keys(sample).map((column) => [column, (row as Row)[column]]));
}

describe('the entities of the HR record under both ORMs', () => {
	let directory: string;
	let dataSource: DataSource;
	let orm: MikroORM;

	beforeAll(async () => {
		directory = mkdtempSync(join(tmpdir(), 'hr-record-entities-'));
		const database = join(directory, 'hr.sqlite3');
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database,
			entities: [...CORE_ENTITIES, ...HR_ENTITIES],
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		await createPlatformTables(dataSource);
		await runTableMigration(dataSource);
		orm = await MikroORM.init({
			driver: BetterSqliteDriver,
			dbName: database,
			entities: [...CORE_ENTITIES, ...HR_ENTITIES],
			namingStrategy: EntityCaseNamingStrategy,
			allowGlobalContext: true
		});
	}, 120_000);

	afterAll(async () => {
		await orm?.close(true);
		await dataSource?.destroy();
		rmSync(directory, { recursive: true, force: true });
		if (previousOrm === undefined) {
			delete process.env['DB_ORM'];
		} else {
			process.env['DB_ORM'] = previousOrm;
		}
		if (previousType === undefined) {
			delete process.env['DB_TYPE'];
		} else {
			process.env['DB_TYPE'] = previousType;
		}
	});

	afterEach(async () => {
		for (const table of [...HR_RECORD_TABLES].reverse()) {
			await dataSource.query(`DELETE FROM "${table.name}"`);
		}
	});

	/** The TypeORM repository class of the entity, over its repository of the data source, as Nest builds it. */
	function typeOrmRepository(entity: EntityClass): Repository<object> {
		const name = `TypeOrm${entity.name}Repository` as keyof typeof repositories;
		const RepositoryClass = repositories[name] as unknown as new (inner: Repository<object>) => Repository<object>;
		return new RepositoryClass(dataSource.getRepository(entity));
	}

	function mikroOrmRepository(entity: EntityClass) {
		return orm.em.fork().getRepository(entity);
	}

	/** Inserts a row through the MikroORM repository the way the platform's services build a new one. */
	async function insertWithMikroOrm(entity: EntityClass, row: Row): Promise<string> {
		const repository = mikroOrmRepository(entity);
		const created = createNewMikroOrmEntity(repository, row, { partial: true, managed: true });
		await repository.getEntityManager().persistAndFlush(created);
		return String((created as Row)['id']);
	}

	it('covers every table of the migration with one entity, in the order of its references', () => {
		const tables = HR_ENTITIES.map((entity) => dataSource.getMetadata(entity).tableName);
		expect(tables).toEqual(HR_RECORD_TABLES.map((table) => table.name));
	});

	it.each(HR_RECORD_TABLES.map((table, index) => [HR_ENTITIES[index].name, HR_ENTITIES[index], table] as const))(
		'%s maps the columns, references and indexes of its table on TypeORM and MikroORM',
		(_name, entity, table) => {
			const expected = migratedMapping(table);
			expect(typeOrmMapping(dataSource.getMetadata(entity))).toEqual(expected);
			expect(mikroOrmMapping(orm.getMetadata().get(entity.name))).toEqual(expected);
		}
	);

	it('states the rows each unique rule holds for as the migration does', () => {
		for (const [index, table] of HR_RECORD_TABLES.entries()) {
			const metadata = dataSource.getMetadata(HR_ENTITIES[index]);
			const declared = metadata.indices.filter((entry) => entry.isUnique);
			const migrated = tableIndexes('postgres', table).filter((entry) => entry.unique);
			expect(Object.fromEntries(declared.map((entry) => [entry.name, entry.where]))).toEqual(
				Object.fromEntries(migrated.map((entry) => [entry.name, entry.where?.postgres]))
			);
		}
	});

	it('gives each entity its MikroORM repository', () => {
		for (const entity of HR_ENTITIES) {
			expect(mikroOrmRepository(entity).constructor.name).toBe(`MikroOrm${entity.name}Repository`);
		}
	});

	it('reads through MikroORM every row TypeORM saved', async () => {
		const ids: Record<string, string> = {};
		for (const entity of HR_ENTITIES) {
			const sample = sampleRow(entity.name, ids);
			const repository = typeOrmRepository(entity);
			const saved = await repository.save(repository.create(sample));
			const id = String((saved as Row)['id']);
			ids[entity.name] = id;

			const read = await mikroOrmRepository(entity).findOneOrFail({ id } as never);

			expect({ entity: entity.name, row: pick(read, sample) }).toEqual({ entity: entity.name, row: sample });
		}
	});

	it('reads through TypeORM every row MikroORM saved', async () => {
		const ids: Record<string, string> = {};
		for (const entity of HR_ENTITIES) {
			const sample = sampleRow(entity.name, ids);
			const id = await insertWithMikroOrm(entity, sample);
			ids[entity.name] = id;

			const read = await typeOrmRepository(entity).findOneByOrFail({ id } as never);

			expect({ entity: entity.name, row: pick(read, sample) }).toEqual({ entity: entity.name, row: sample });
		}
	});

	it('starts a profile at version 1 without a daily summary, whichever ORM writes it', async () => {
		const [profile] = HR_ENTITIES.filter((entity) => entity.name === 'EmployeeHrProfile');
		const typeOrm = typeOrmRepository(profile);
		await typeOrm.save(typeOrm.create({ ...SCOPE, employeeId: EMPLOYEE_ID } as Row));
		await insertWithMikroOrm(profile, { ...SCOPE, employeeId: ACME.managerId });

		const rows = await typeOrm.find();

		expect(rows.map((row) => pick(row, { version: 0, dailySummary: 0, birthdayShared: 0 }))).toEqual([
			{ version: 1, dailySummary: false, birthdayShared: null },
			{ version: 1, dailySummary: false, birthdayShared: null }
		]);
	});
});
