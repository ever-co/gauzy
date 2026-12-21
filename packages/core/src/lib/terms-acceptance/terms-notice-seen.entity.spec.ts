import { MikroORM } from '@mikro-orm/core';
import { BetterSqliteDriver } from '@mikro-orm/better-sqlite';
import { TermsNoticeSeen } from './terms-notice-seen.entity';

describe('TermsNoticeSeen', () => {
	it('has its three-part key for MikroORM too, which reads every entity at start-up whichever ORM is in use', async () => {
		const orm = await MikroORM.init<BetterSqliteDriver>({
			driver: BetterSqliteDriver,
			dbName: ':memory:',
			entities: [TermsNoticeSeen],
			connect: false
		});

		expect(orm.getMetadata().get(TermsNoticeSeen.name).primaryKeys).toEqual(['userId', 'documentId', 'version']);

		await orm.close();
	});
});
