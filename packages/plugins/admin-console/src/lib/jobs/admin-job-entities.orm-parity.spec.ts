/**
 * The job summary, control, run request, worker heartbeat, error group and error occurrence entities map, on both
 * ORMs, exactly the columns the jobs and errors migration creates, with the same nullability.
 *
 * The kernel barrel boots the whole application graph; the entities read only the entity graph, the decorators, the
 * version column, the numeric column transformer and the MikroORM repository base, and the migration only the
 * migration helpers.
 */
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/core/entities/internal'),
	...jest.requireActual('@gauzy/core/src/lib/core/decorators/entity'),
	...jest.requireActual('@gauzy/core/src/lib/concurrency/versioned-column.decorator'),
	...jest.requireActual('@gauzy/core/src/lib/export-import/skip-export.decorator'),
	...jest.requireActual('@gauzy/core/src/lib/shared/pipes/column-numeric-transformer.pipe'),
	...jest.requireActual('@gauzy/core/src/lib/core/repository/mikro-orm-base-entity.repository'),
	...jest.requireActual('@gauzy/core/src/lib/database/migration-helpers')
}));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, getMetadataArgsStorage } from 'typeorm';

type EntityName =
	| 'AdminJobSummary'
	| 'AdminJobControl'
	| 'AdminJobRunRequest'
	| 'AdminWorkerHeartbeat'
	| 'AdminErrorGroup'
	| 'AdminErrorOccurrence';
type EntityClass = abstract new (...args: never[]) => unknown;

/** The two members of MikroORM's `MetadataStorage` this spec reads. */
interface IMikroOrmStorage {
	PATH_SYMBOL: symbol;
	getMetadata(className: string, path: string): { properties: Record<string, { nullable?: boolean }> };
}

interface ILoadedEntities {
	classes: Record<EntityName, EntityClass>;
	mikroOrmStorage: IMikroOrmStorage;
}

/** A column and whether it takes a null. */
type ColumnShape = [name: string, nullable: boolean];

const ENTITIES: Record<EntityName, { file: string; table: string }> = {
	AdminJobSummary: { file: './admin-job-summary.entity', table: 'admin_job_summary' },
	AdminJobControl: { file: './admin-job-control.entity', table: 'admin_job_control' },
	AdminJobRunRequest: { file: './admin-job-run-request.entity', table: 'admin_job_run_request' },
	AdminWorkerHeartbeat: { file: '../workers/admin-worker-heartbeat.entity', table: 'admin_worker_heartbeat' },
	AdminErrorGroup: { file: '../errors/admin-error-group.entity', table: 'admin_error_group' },
	AdminErrorOccurrence: { file: '../errors/admin-error-occurrence.entity', table: 'admin_error_occurrence' }
};

const NAMES = Object.keys(ENTITIES) as EntityName[];

/** Loading the entity graph twice, once per ORM, takes longer than a test's default five seconds. */
const LOAD_TIMEOUT_MS = 180_000;

function sorted(columns: ColumnShape[]): ColumnShape[] {
	return [...columns].sort(([left], [right]) => left.localeCompare(right));
}

/**
 * The decorators register the active ORM's mapping when the class is defined, so each half loads the entities in a
 * fresh module registry under its own `DB_ORM`.
 */
async function loadEntities(orm: 'typeorm' | 'mikro-orm'): Promise<ILoadedEntities> {
	const previous = process.env.DB_ORM;
	process.env.DB_ORM = orm;
	let loaded: ILoadedEntities | undefined;
	try {
		await jest.isolateModulesAsync(async () => {
			const classes = {} as Record<EntityName, EntityClass>;
			for (const name of NAMES) {
				classes[name] = require(ENTITIES[name].file)[name];
			}
			loaded = { classes, mikroOrmStorage: require('@mikro-orm/core').MetadataStorage };
		});
	} finally {
		if (previous === undefined) {
			delete process.env.DB_ORM;
		} else {
			process.env.DB_ORM = previous;
		}
	}
	return loaded as ILoadedEntities;
}

/** The columns an entity declares itself, as TypeORM maps them. */
function typeOrmColumnsOf(entity: EntityClass): ColumnShape[] {
	const own = getMetadataArgsStorage().columns.filter((args) => args.target === entity);
	return sorted(own.map((args) => [args.propertyName, args.options.nullable === true]));
}

/** The columns an entity declares itself, as MikroORM maps them. */
function mikroOrmColumnsOf(entity: EntityClass, storage: IMikroOrmStorage): ColumnShape[] {
	const metadata = storage.getMetadata(entity.name, Reflect.get(entity, storage.PATH_SYMBOL));
	const properties = Object.entries(metadata.properties);
	return sorted(properties.map(([name, property]) => [name, property.nullable === true]));
}

describe('job, worker and error entities against the jobs and errors tables', () => {
	let dataSource: DataSource;
	let dbPath: string;
	let typeOrm: ILoadedEntities;
	let mikroOrm: ILoadedEntities;

	/** The columns of a table, the tenant base columns aside. */
	async function ownColumnsOf(table: string): Promise<ColumnShape[]> {
		const base: Array<{ name: string }> = await dataSource.query(`PRAGMA table_info("base_probe")`);
		const baseNames = new Set(base.map((column) => column.name));
		const columns: Array<{ name: string; notnull: number }> = await dataSource.query(
			`PRAGMA table_info("${table}")`
		);
		const own = columns.filter((column) => !baseNames.has(column.name));
		return sorted(own.map((column) => [column.name, column.notnull === 0]));
	}

	beforeAll(async () => {
		typeOrm = await loadEntities('typeorm');
		mikroOrm = await loadEntities('mikro-orm');
		const { tenantOrganizationBaseColumns } = jest.requireActual('@gauzy/core/src/lib/database/migration-helpers');
		const { CreateAdminJobsAndErrorsTables1791000029100 } = jest.requireActual(
			'../database/migrations/1791000029100-CreateAdminJobsAndErrorsTables'
		);
		dbPath = path.join(os.tmpdir(), `gauzy-admin-jobs-entities-${process.pid}-${Date.now()}.sqlite3`);
		dataSource = new DataSource({ type: 'better-sqlite3', database: dbPath, synchronize: false, logging: false });
		await dataSource.initialize();
		await dataSource.query('CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL)');
		await dataSource.query('CREATE TABLE "organization" ("id" varchar PRIMARY KEY NOT NULL)');
		await dataSource.query(`CREATE TABLE "base_probe" (${tenantOrganizationBaseColumns('sqlite')})`);
		const queryRunner = dataSource.createQueryRunner();
		await new CreateAdminJobsAndErrorsTables1791000029100().up(queryRunner);
		await queryRunner.release();
	}, LOAD_TIMEOUT_MS);

	afterAll(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(dbPath, { force: true });
	});

	it.each(NAMES)('%s maps every column of its table on TypeORM, nullable where the table is', async (name) => {
		const table = await ownColumnsOf(ENTITIES[name].table);

		expect(typeOrmColumnsOf(typeOrm.classes[name])).toEqual(table);
	});

	it.each(NAMES)('%s maps the same columns on MikroORM', async (name) => {
		const table = await ownColumnsOf(ENTITIES[name].table);

		expect(mikroOrmColumnsOf(mikroOrm.classes[name], mikroOrm.mikroOrmStorage)).toEqual(table);
	});
});
