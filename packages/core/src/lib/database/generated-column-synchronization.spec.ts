import { DataSource } from 'typeorm';
import { recordMigratedGeneratedColumns } from './generated-column-synchronization';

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
