// Must stay first: loads the entity graph before an entity is read (see user.create.handler.spec.ts).
import '../core/entities/internal';

import { DataSource, Table } from 'typeorm';
import { coreEntities } from '../core/entities';
import { RequestContext } from '../core/context';
import { Language } from './language.entity';
import { LanguageController } from './language.controller';
import { LanguageService } from './language.service';
import { TypeOrmLanguageRepository } from './repository/type-orm-language.repository';

const TIMEOUT = 5 * 60 * 1000;
const LANGUAGE = '5a000000-0000-4000-8000-000000000001';
const TENANTS = [
	{
		tenantId: '5a000000-0000-4000-8000-0000000000a1',
		organizationId: '5a000000-0000-4000-8000-0000000000b1',
		linkId: '5a000000-0000-4000-8000-0000000000c1',
		name: 'First organization'
	},
	{
		tenantId: '5a000000-0000-4000-8000-0000000000a2',
		organizationId: '5a000000-0000-4000-8000-0000000000b2',
		linkId: '5a000000-0000-4000-8000-0000000000c2',
		name: 'Second organization'
	}
];

/** Over the real entities and rows of two tenants that use the same language, read without a sign-in. */
describe('the public list of languages, on SQLite', () => {
	let dataSource: DataSource;
	let controller: LanguageController;

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: coreEntities,
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		// Only the tables a read of an organization joins exist, so the keys that point at the others are not checked
		await dataSource.query('PRAGMA foreign_keys = OFF');
		const queryRunner = dataSource.createQueryRunner();
		for (const name of ['Language', 'OrganizationLanguage', 'Organization', 'ImageAsset']) {
			await queryRunner.createTable(Table.create(dataSource.getMetadata(name), dataSource.driver));
		}

		await dataSource.getRepository('Language').insert({ id: LANGUAGE, name: 'English', code: 'en', color: '' });
		for (const { tenantId, organizationId, linkId, name } of TENANTS) {
			const organization = { id: organizationId, tenantId, name, currency: 'USD', defaultValueDateType: 'TODAY' };
			await dataSource.getRepository('Organization').insert(organization);
			await dataSource.getRepository('OrganizationLanguage').insert({
				id: linkId,
				tenantId,
				organizationId,
				languageCode: 'en',
				name: 'English',
				level: 'Native'
			});
		}

		const repository = new TypeOrmLanguageRepository(dataSource.getRepository(Language));
		controller = new LanguageController(new LanguageService(repository, {} as never));
	}, TIMEOUT);

	afterAll(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	afterEach(() => jest.restoreAllMocks());

	it.each([
		['nothing else', undefined],
		['the organizations that use a language', ['organizationLanguages', 'organizationLanguages.organization']]
	])('answers the language and no organization when the query asks for %s', async (_label, relations) => {
		jest.spyOn(RequestContext, 'currentRequestContext').mockReturnValue({} as never);

		const answer = await controller.findAll({ relations });

		expect(answer.items).toMatchObject([{ id: LANGUAGE, code: 'en' }]);
		const text = JSON.stringify(answer);
		for (const { name, tenantId } of TENANTS) {
			expect(text).not.toContain(name);
			expect(text).not.toContain(tenantId);
		}
	});
});
