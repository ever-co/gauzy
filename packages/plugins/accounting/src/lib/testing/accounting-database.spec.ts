import { existsSync } from 'node:fs';
import { DataSource } from 'typeorm';
import { AccountingDatabase } from './accounting-database';

describe('the throwaway accounting database', () => {
	afterEach(() => jest.restoreAllMocks());

	it('disconnects and removes its file when the platform tables cannot be created', async () => {
		const destroy = jest.spyOn(DataSource.prototype, 'destroy');
		const query = DataSource.prototype.query;
		jest.spyOn(DataSource.prototype, 'query').mockImplementation(function (this: DataSource, sql, ...rest) {
			if (String(sql).startsWith('CREATE TABLE "organization"')) {
				return Promise.reject(new Error('the second table was refused'));
			}
			return query.call(this, sql, ...rest);
		});

		await expect(AccountingDatabase.onSqlite()).rejects.toThrow('the second table was refused');

		expect(destroy).toHaveBeenCalledTimes(1);
		const [dataSource] = destroy.mock.contexts as DataSource[];
		expect(dataSource.isInitialized).toBe(false);
		expect(existsSync(String(dataSource.options.database))).toBe(false);
	});
});
