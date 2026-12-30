import { DataSource } from 'typeorm';
import {
	leaveExpressionIndexesToMigrations,
	withExpressionIndexesLeftToMigrations
} from './expression-index-synchronization';

interface DeclaredIndex {
	name: string;
	synchronize: boolean;
}

/** A data source of `type` whose database holds `held` on an expression, with the tables and indexes `declared`. */
function dataSourceOn(
	type: string,
	held: { table: string; name: string }[],
	declared: Record<string, DeclaredIndex[]>
) {
	const query = jest.fn().mockResolvedValue(held);
	const entityMetadatas = Object.entries(declared).map(([tableName, indices]) => ({ tableName, indices }));
	const dataSource = { options: { type }, query, entityMetadatas } as unknown as DataSource;
	return { dataSource, query };
}

function synchronizedNames(declared: Record<string, DeclaredIndex[]>): string[] {
	const indexes = Object.values(declared).flat();
	const synchronized = indexes.filter((index) => index.synchronize);
	return synchronized.map((index) => index.name);
}

describe('leaveExpressionIndexesToMigrations', () => {
	it('leaves on PostgreSQL every declared index the database holds on an expression, on its own table only', async () => {
		const declared = {
			channel: [
				{ name: 'UQ_channel_org_code', synchronize: true },
				{ name: 'UQ_channel_default', synchronize: true },
				{ name: 'IDX_channel_org_status', synchronize: true }
			],
			region: [{ name: 'UQ_region_default', synchronize: true }],
			sequence: [{ name: 'UQ_sequence_org_key_no_channel', synchronize: false }]
		};
		const { dataSource } = dataSourceOn(
			'postgres',
			[
				{ table: 'channel', name: 'UQ_channel_org_code' },
				{ table: 'channel', name: 'UQ_channel_default' },
				{ table: 'acme_region', name: 'UQ_region_default' },
				{ table: 'acme', name: 'UQ_acme_lower_email' }
			],
			declared
		);

		await leaveExpressionIndexesToMigrations(dataSource);

		expect(synchronizedNames(declared)).toEqual(['IDX_channel_org_status', 'UQ_region_default']);
	});

	it('synchronizes every declared index of a database that holds none on an expression', async () => {
		const declared = { channel: [{ name: 'UQ_channel_default', synchronize: true }] };
		const { dataSource } = dataSourceOn('postgres', [], declared);

		await leaveExpressionIndexesToMigrations(dataSource);

		expect(synchronizedNames(declared)).toEqual(['UQ_channel_default']);
	});

	it.each(['mysql', 'better-sqlite3', 'sqlite'])('reads nothing and changes nothing on %s', async (type) => {
		const declared = { channel: [{ name: 'UQ_channel_default', synchronize: true }] };
		const { dataSource, query } = dataSourceOn(type, [{ table: 'channel', name: 'UQ_channel_default' }], declared);

		await leaveExpressionIndexesToMigrations(dataSource);

		expect({ queried: query.mock.calls.length, synchronized: synchronizedNames(declared) }).toEqual({
			queried: 0,
			synchronized: ['UQ_channel_default']
		});
	});
});

describe('withExpressionIndexesLeftToMigrations', () => {
	const held = [
		{ table: 'channel', name: 'UQ_channel_default' },
		{ table: 'channel', name: 'UQ_channel_org_code' }
	];

	/** Two indexes the database holds on an expression, the second declared without synchronization. */
	function declaredIndexes(): Record<string, DeclaredIndex[]> {
		return {
			channel: [
				{ name: 'UQ_channel_default', synchronize: true },
				{ name: 'UQ_channel_org_code', synchronize: false },
				{ name: 'IDX_channel_org_status', synchronize: true }
			]
		};
	}

	it('leaves those indexes out of the build, then gives back to synchronization only the ones it took', async () => {
		const declared = declaredIndexes();
		const { dataSource } = dataSourceOn('postgres', held, declared);

		const during = await withExpressionIndexesLeftToMigrations(dataSource, async () => synchronizedNames(declared));

		expect({ during, after: synchronizedNames(declared) }).toEqual({
			during: ['IDX_channel_org_status'],
			after: ['UQ_channel_default', 'IDX_channel_org_status']
		});
	});

	it('gives them back when the build fails', async () => {
		const declared = declaredIndexes();
		const { dataSource } = dataSourceOn('postgres', held, declared);

		const build = withExpressionIndexesLeftToMigrations(dataSource, async () => {
			throw new Error('synchronization failed');
		});

		await expect(build).rejects.toThrow('synchronization failed');
		expect(synchronizedNames(declared)).toEqual(['UQ_channel_default', 'IDX_channel_org_status']);
	});
});
