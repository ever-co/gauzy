// Must stay first: loads the entity graph before an entity is read (see user.create.handler.spec.ts).
import '../core/entities/internal';

import { DataSource, Table } from 'typeorm';
import { coreEntities } from '../core/entities';
import { coreSubscribers } from '../core/entities/subscribers';
import { SharedEntity } from './shared-entity.entity';

const TIMEOUT = 5 * 60 * 1000;

const SHARE_RULES = { fields: ['name'], relations: { image: { fields: ['fullUrl'] } } };
const SHARED_OPTIONS = { theme: 'dark' };

/** SQLite has no JSON column, so a link is only stored when the subscriber the API registers writes its rules as text. */
describe('SharedEntity: a link stored on SQLite with the subscribers of the API', () => {
	let dataSource: DataSource;

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: coreEntities,
			subscribers: [...coreSubscribers],
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		const table = Table.create(dataSource.getMetadata(SharedEntity), dataSource.driver);
		await dataSource.createQueryRunner().createTable(table);
	}, TIMEOUT);

	afterAll(async () => {
		await dataSource?.destroy();
	});

	it('keeps the rules and the options, and reads them back as objects', async () => {
		const repository = dataSource.getRepository(SharedEntity);
		const { id } = await repository.save(
			repository.create({
				tenantId: '6b000000-0000-4000-8000-00000000000a',
				organizationId: '6b000000-0000-4000-8000-0000000000a1',
				entity: 'OrganizationProject' as SharedEntity['entity'],
				entityId: '6b000000-0000-4000-8000-0000000000d1',
				token: 'share-link-token',
				shareRules: SHARE_RULES,
				sharedOptions: SHARED_OPTIONS
			})
		);

		const link = await repository.findOneByOrFail({ id });

		expect(link.shareRules).toEqual(SHARE_RULES);
		expect(link.sharedOptions).toEqual(SHARED_OPTIONS);
	});
});
