import { DataSource } from 'typeorm';
import {
	recordMigratedGeneratedColumns,
	takeKeyColumnGenerations,
	withKeyColumnGenerations
} from './generated-column-synchronization';

interface DeclaredColumn {
	databaseName: string;
	generatedType?: 'STORED' | 'VIRTUAL';
	asExpression?: string;
}

/** What the stand-in MySQL database holds. */
interface HeldState {
	hasMetadataTable: boolean;
	generated: { table: string; name: string }[];
	recorded: { table: string; name: string }[];
}

const DELETED_KEY: DeclaredColumn = {
	databaseName: 'deletedKey',
	generatedType: 'STORED',
	asExpression: "IF(`deletedAt` IS NULL, '0', `id`)"
};

const RUNNING_TIMER_KEY: DeclaredColumn = {
	databaseName: 'runningTimerKey',
	generatedType: 'VIRTUAL',
	asExpression: 'IF(`isRunning` = 1, `employeeId`, NULL)'
};

/** A data source of `type` whose entities declare `declared` and whose database holds `held`. */
function dataSourceOn(type: string, declared: Record<string, DeclaredColumn[]>, held: HeldState) {
	const inserted: unknown[][] = [];
	const query = jest.fn(async (sql: string, parameters?: unknown[]) => {
		const readsMetadataTable = sql.includes('`information_schema`.`TABLES`');
		if (readsMetadataTable && held.hasMetadataTable) {
			return [{ present: 1 }];
		}
		if (readsMetadataTable) {
			return [];
		}
		if (sql.includes('`information_schema`.`COLUMNS`')) {
			return held.generated.map((column) => ({ schema: 'gauzy_sync_example', ...column }));
		}
		if (sql.startsWith('SELECT `table`, `name` FROM `typeorm_metadata`')) {
			return held.recorded;
		}
		if (sql.startsWith('INSERT INTO `typeorm_metadata`')) {
			inserted.push(parameters ?? []);
		}
		return [];
	});
	const entityMetadatas = Object.entries(declared).map(([tableName, columns]) => ({ tableName, columns }));
	const dataSource = {
		options: { type },
		metadataTableName: 'typeorm_metadata',
		entityMetadatas,
		query
	} as unknown as DataSource;
	return { dataSource, query, inserted };
}

describe('recordMigratedGeneratedColumns', () => {
	it('records on MySQL the declared expression of every generated column held without a record', async () => {
		const { dataSource, inserted } = dataSourceOn(
			'mysql',
			{
				channel: [{ databaseName: 'code' }, DELETED_KEY],
				region: [DELETED_KEY],
				time_log: [RUNNING_TIMER_KEY]
			},
			{
				hasMetadataTable: true,
				generated: [
					{ table: 'channel', name: 'deletedKey' },
					{ table: 'region', name: 'deletedKey' },
					{ table: 'time_log', name: 'runningTimerKey' },
					{ table: 'acme', name: 'searchKey' }
				],
				recorded: [{ table: 'region', name: 'deletedKey' }]
			}
		);

		await recordMigratedGeneratedColumns(dataSource);

		expect(inserted).toEqual([
			['GENERATED_COLUMN', 'gauzy_sync_example', 'channel', 'deletedKey', DELETED_KEY.asExpression],
			['GENERATED_COLUMN', 'gauzy_sync_example', 'time_log', 'runningTimerKey', RUNNING_TIMER_KEY.asExpression]
		]);
	});

	it('records nothing for a declared generated column the database does not hold as one', async () => {
		const { dataSource, inserted } = dataSourceOn(
			'mysql',
			{ channel: [DELETED_KEY] },
			{ hasMetadataTable: true, generated: [], recorded: [] }
		);

		await recordMigratedGeneratedColumns(dataSource);

		expect(inserted).toEqual([]);
	});

	it('reads nothing more on a MySQL database without the metadata table', async () => {
		const { dataSource, query } = dataSourceOn(
			'mysql',
			{ channel: [DELETED_KEY] },
			{ hasMetadataTable: false, generated: [{ table: 'channel', name: 'deletedKey' }], recorded: [] }
		);

		await recordMigratedGeneratedColumns(dataSource);

		expect(query).toHaveBeenCalledTimes(1);
	});

	it.each(['postgres', 'better-sqlite3', 'sqlite'])('reads nothing and records nothing on %s', async (type) => {
		const { dataSource, query } = dataSourceOn(
			type,
			{ channel: [DELETED_KEY] },
			{ hasMetadataTable: true, generated: [{ table: 'channel', name: 'deletedKey' }], recorded: [] }
		);

		await recordMigratedGeneratedColumns(dataSource);

		expect(query).not.toHaveBeenCalled();
	});
});

describe('takeKeyColumnGenerations and withKeyColumnGenerations', () => {
	/** A key column: generated, never read or written. */
	const keyColumn = () => ({ ...DELETED_KEY, isSelect: false, isInsert: false, isUpdate: false });

	/** A generated column the entity reads. */
	const readColumn = () => ({ ...RUNNING_TIMER_KEY, isSelect: true, isInsert: false, isUpdate: false });

	function dataSourceWith(...columns: DeclaredColumn[]): DataSource {
		return { entityMetadatas: [{ tableName: 'time_log', columns }] } as unknown as DataSource;
	}

	function generationOf(column: DeclaredColumn): DeclaredColumn {
		return {
			databaseName: column.databaseName,
			generatedType: column.generatedType,
			asExpression: column.asExpression
		};
	}

	it('takes the generation off a generated column never read or written, and leaves it on one the entity reads', () => {
		const key = keyColumn();
		const read = readColumn();

		takeKeyColumnGenerations(dataSourceWith(key, read));

		expect([generationOf(key), generationOf(read)]).toEqual([
			{ databaseName: 'deletedKey', generatedType: undefined, asExpression: undefined },
			RUNNING_TIMER_KEY
		]);
	});

	it('puts the generation back while a build runs, and takes it off again after it, failed or not', async () => {
		const key = keyColumn();
		const dataSource = dataSourceWith(key);
		takeKeyColumnGenerations(dataSource);
		const seen: DeclaredColumn[] = [];
		const failure = new Error('the build failed');

		const built = await withKeyColumnGenerations(dataSource, async () => {
			seen.push(generationOf(key));
			return 'built';
		});
		const failed = withKeyColumnGenerations(dataSource, async () => {
			seen.push(generationOf(key));
			throw failure;
		});

		await expect(failed).rejects.toBe(failure);
		expect({ built, seen, after: generationOf(key) }).toEqual({
			built: 'built',
			seen: [DELETED_KEY, DELETED_KEY],
			after: { databaseName: 'deletedKey', generatedType: undefined, asExpression: undefined }
		});
	});

	it('runs the build of a data source that took nothing off with its metadata as it is', async () => {
		const key = keyColumn();
		const dataSource = dataSourceWith(key);

		const seen = await withKeyColumnGenerations(dataSource, async () => generationOf(key));

		expect({ seen, after: generationOf(key) }).toEqual({ seen: DELETED_KEY, after: DELETED_KEY });
	});
});
