import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { MikroORM } from '@mikro-orm/core';
import type { DataSource, EntityMetadata, QueryRunner } from 'typeorm';

/**
 * The columns the CRM keeps on contacts, deals, pipelines and memberships, on both ORMs.
 *
 * Three things are checked against one SQLite file whose tables TypeORM created from the platform's mapping: the two
 * mappings state the columns and indexes `AddCrmColumnsToContactsAndDeals1791000051100` adds, a value written through
 * one of them is read back as it was, and a contact keeps the lookup keys of its phone, name and website whichever ORM
 * writes it. The real services run; only the caller is stood in for.
 */
const TIMEOUT = 10 * 60 * 1000;

const TENANT = '7f000000-0000-4000-8000-00000000000a';
const OTHER_TENANT = '7f000000-0000-4000-8000-00000000000b';
const ORG = '7f000000-0000-4000-8000-0000000000f1';
const OTHER_ORG = '7f000000-0000-4000-8000-0000000000f2';
const USER = '7f000000-0000-4000-8000-0000000000e1';
const PIPELINE = '7f000000-0000-4000-8000-0000000000c1';
const STAGE = '7f000000-0000-4000-8000-0000000000b1';

const ORMS = ['typeorm', 'mikro-orm'] as const;
type OrmType = (typeof ORMS)[number];
type Row = Record<string, any>;

/** What the migration adds, read from the statements it issues on MySQL, whose types state their nullability. */
async function addedByTheMigration(Migration: new () => { up(queryRunner: QueryRunner): Promise<void> }) {
	const statements: string[] = [];
	jest.spyOn(console, 'log').mockImplementation(() => undefined);
	await new Migration().up({
		connection: { options: { type: 'mysql' } },
		isTransactionActive: false,
		hasTable: async () => true,
		query: async (sql: string) => {
			statements.push(sql);
			return [];
		}
	} as unknown as QueryRunner);

	const matches = (pattern: RegExp) =>
		statements.map((sql) => pattern.exec(sql)).filter((match): match is RegExpExecArray => match !== null);
	return {
		columns: matches(/^ALTER TABLE `(\w+)` ADD COLUMN `(\w+)` (.+)$/).map(([, table, column, type]) => ({
			table,
			column,
			nullable: !type.includes('NOT NULL')
		})),
		indexes: matches(/^CREATE (UNIQUE )?INDEX `(\w+)` ON `(\w+)` \((.+)\)$/).map(
			([, unique, name, table, columns]) => ({
				table,
				name,
				unique: Boolean(unique),
				columns: columns.replace(/`/g, '').split(', ')
			})
		)
	};
}

describe('The columns the CRM keeps on existing records', () => {
	const file = path.join(os.tmpdir(), `gauzy-crm-columns-parity-${process.pid}-${Date.now()}.sqlite3`);
	const scope = { tenantId: TENANT, organizationId: ORG };
	let dataSource: DataSource;
	let orm: MikroORM;
	let loaded: any;

	/**
	 * A service of one request: MikroORM reads and writes through a context of its own. It follows a transaction the
	 * service opens, as the entity manager of the application does and a fork by default does not.
	 */
	const serviceOf = (name: 'Contact' | 'Deal' | 'OrganizationContact') => (ormType: OrmType) => {
		const { entity, Service, TypeOrmRepository, MikroOrmRepository } = loaded[name];
		const service = new Service(
			new TypeOrmRepository(dataSource.getRepository(entity)),
			new MikroOrmRepository(orm.em.fork({ useContext: true }), entity)
		);
		Object.defineProperty(service, 'ormType', { value: ormType });
		return service;
	};
	const contacts = serviceOf('OrganizationContact');
	const details = serviceOf('Contact');
	const deals = serviceOf('Deal');

	const insert = async (table: string, row: Row): Promise<void> => {
		const columns = Object.keys(row);
		await dataSource.query(
			`INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(', ')}) VALUES (${columns
				.map(() => '?')
				.join(', ')})`,
			columns.map((column) => row[column])
		);
	};

	const keysOf = async (id: string): Promise<Row> => {
		const [row] = await dataSource.query(
			`SELECT "phoneKey", "nameKey", "websiteDomain" FROM "organization_contact" WHERE "id" = ?`,
			[id]
		);
		return row;
	};

	/** A stored contact with contact details, as an installation has them from before the keys. */
	const storedContact = async (row: Row = {}): Promise<{ id: string; contactId: string }> => {
		const [id, contactId] = [randomUUID(), randomUUID()];
		const { tenantId = TENANT, organizationId = ORG } = row;
		await insert('contact', { id: contactId, tenantId, organizationId });
		await insert('organization_contact', { id, name: 'The Mill', contactId, ...scope, ...row });
		return { id, contactId };
	};

	beforeAll(async () => {
		const previous = { DB_ORM: process.env.DB_ORM, DB_TYPE: process.env.DB_TYPE };
		process.env.DB_ORM = 'mikro-orm';
		process.env.DB_TYPE = 'better-sqlite3';

		try {
			await jest.isolateModulesAsync(async () => {
				// MikroORM keeps decorator metadata in a process-wide store; this load's decorators write the
				// mapping under test into an empty one.
				require('@mikro-orm/core').MetadataStorage.clear();

				// Must be first: loads the entity graph before a service pulls an entity.
				const { Contact, Deal, OrganizationContact } = require('./internal');

				const { coreEntities } = require('.');
				const { DataSource } = require('typeorm');
				const { MikroORM, EntityCaseNamingStrategy } = require('@mikro-orm/core');
				const { BetterSqliteDriver } = require('@mikro-orm/better-sqlite');
				const { SoftDeleteHandler } = require('mikro-orm-soft-delete');
				const {
					MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS,
					TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
				} = require('@gauzy/config');
				const {
					OrganizationContactSubscriber
				} = require('../../organization-contact/organization-contact.subscriber');

				loaded = {
					RequestContext: require('../context/request-context').RequestContext,
					Migration: require('../../database/migrations/1791000051100-AddCrmColumnsToContactsAndDeals')
						.AddCrmColumnsToContactsAndDeals1791000051100,
					DealCommentAccessPolicy: require('../../deal/deal-comment-access.policy').DealCommentAccessPolicy,
					PublicOrganizationService: require('../../public-share/organization/public-organization.service')
						.PublicOrganizationService,
					Contact: {
						entity: Contact,
						Service: require('../../contact/contact.service').ContactService,
						TypeOrmRepository: require('../../contact/repository/type-orm-contact.repository')
							.TypeOrmContactRepository,
						MikroOrmRepository: require('../../contact/repository/mikro-orm-contact.repository')
							.MikroOrmContactRepository
					},
					Deal: {
						entity: Deal,
						Service: require('../../deal/deal.service').DealService,
						TypeOrmRepository: require('../../deal/repository/type-orm-deal.repository')
							.TypeOrmDealRepository,
						MikroOrmRepository: require('../../deal/repository/mikro-orm-deal.repository')
							.MikroOrmDealRepository
					},
					OrganizationContact: {
						entity: OrganizationContact,
						Service: require('../../organization-contact/organization-contact.service')
							.OrganizationContactService,
						TypeOrmRepository:
							require('../../organization-contact/repository/type-orm-organization-contact.repository')
								.TypeOrmOrganizationContactRepository,
						MikroOrmRepository:
							require('../../organization-contact/repository/mikro-orm-organization-contact.repository')
								.MikroOrmOrganizationContactRepository
					}
				};

				dataSource = new DataSource({
					type: 'better-sqlite3',
					database: file,
					entities: coreEntities,
					subscribers: [OrganizationContactSubscriber],
					synchronize: true,
					logging: false,
					invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
				});
				await dataSource.initialize();

				orm = await MikroORM.init({
					driver: BetterSqliteDriver,
					dbName: file,
					entities: coreEntities,
					subscribers: [new OrganizationContactSubscriber()],
					namingStrategy: EntityCaseNamingStrategy,
					extensions: [SoftDeleteHandler],
					autoJoinRefsForFilters: MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS,
					allowGlobalContext: true,
					discovery: { warnWhenNoEntities: false }
				});
			});
		} finally {
			for (const [key, value] of Object.entries(previous)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}

		await insert('tenant', { id: TENANT, name: 'tenant' });
		await insert('tenant', { id: OTHER_TENANT, name: 'other tenant' });
		await insert('organization', { id: ORG, name: 'organization', tenantId: TENANT, currency: 'EUR' });
		await insert('organization', { id: OTHER_ORG, name: 'other', tenantId: OTHER_TENANT, currency: 'EUR' });
		// The caller: an edit stores it as `updatedByUserId`, and both connections enforce foreign keys.
		await insert('user', { id: USER, tenantId: TENANT, firstName: 'Ada', lastName: 'Lovelace' });
		await insert('pipeline', { id: PIPELINE, name: 'Sales', ...scope });
		await insert('pipeline_stage', { id: STAGE, name: 'New', index: 1, pipelineId: PIPELINE, ...scope });
	}, TIMEOUT);

	afterAll(async () => {
		await orm?.close(true);
		if (dataSource?.isInitialized) await dataSource.destroy();
		fs.rmSync(file, { force: true });
	});

	beforeEach(() => {
		const context = loaded.RequestContext;
		jest.spyOn(context, 'currentUser').mockReturnValue({ id: USER, tenantId: TENANT, lastOrganizationId: ORG });
		jest.spyOn(context, 'currentUserId').mockReturnValue(USER);
		jest.spyOn(context, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(context, 'currentOrganizationId').mockReturnValue(ORG);
		jest.spyOn(context, 'currentEmployeeId').mockReturnValue(null);
		jest.spyOn(context, 'hasPermission').mockReturnValue(false);
		jest.spyOn(context, 'hasRoles').mockReturnValue(false);
	});

	afterEach(() => jest.restoreAllMocks());

	describe('in the mappings', () => {
		const typeOrmOf = (table: string): EntityMetadata =>
			dataSource.entityMetadatas.find((metadata) => metadata.tableName === table) as EntityMetadata;

		it('are the columns the migration adds, as nullable or defaulted as it adds them, on both ORMs', async () => {
			const { columns } = await addedByTheMigration(loaded.Migration);
			expect(columns.length).toBeGreaterThan(60);

			const mikroOrm = Object.values(orm.getMetadata().getAll());
			const mapped = columns.map(({ table, column }) => {
				const typeOrmColumn = typeOrmOf(table).columns.find((it) => it.databaseName === column);
				const property = mikroOrm
					.find((metadata) => metadata.tableName === table)
					?.props.find((it) => it.fieldNames?.includes(column) && it.persist !== false);
				return { table, column, typeorm: typeOrmColumn?.isNullable, mikroOrm: Boolean(property?.nullable) };
			});

			expect(mapped).toEqual(
				columns.map(({ table, column, nullable }) => ({
					table,
					column,
					typeorm: nullable,
					mikroOrm: nullable
				}))
			);
		});

		it('have the indexes the migration creates', async () => {
			const { indexes } = await addedByTheMigration(loaded.Migration);
			expect(indexes.length).toBeGreaterThan(15);

			const mapped = indexes.map(({ table, name }) => {
				const index = typeOrmOf(table).indices.find((it) => it.name === name);
				return {
					table,
					name,
					unique: Boolean(index?.isUnique),
					columns: index?.columns.map((it) => it.databaseName)
				};
			});

			expect(mapped).toEqual(indexes);
		});
	});

	describe.each(ORMS)('written and read on %s', (ormType) => {
		it('gives a deal of today its default outcome and leaves the rest empty', async () => {
			const { id } = await deals(ormType).create({ title: 'Pilot', probability: 3, stageId: STAGE, ...scope });

			const deal = await deals(ormType).findOneByIdString(id);

			expect(deal).toMatchObject({ outcome: 'OPEN', probability: 3 });
			expect([deal.amount, deal.probabilityPercent, deal.expectedCloseDate, deal.pipelineId]).toEqual([
				null,
				null,
				null,
				null
			]);
		});

		it('reads the value, the dates and the percentage of a deal back as they were written', async () => {
			const written = {
				amount: '1250.5',
				currency: 'EUR',
				probabilityPercent: 62.5,
				expectedCloseDate: '2027-03-31',
				nextStepDueAt: '2027-01-01',
				pipelineId: PIPELINE,
				ownerUserId: USER,
				outcome: 'WON',
				amountFromLines: true,
				description: 'Two mills, one contract',
				reference: `D-${ormType}`
			};
			const closedAt = new Date('2027-03-30T22:30:00.000Z');

			const { id } = await deals(ormType).create({
				title: 'Renewal',
				probability: 5,
				stageId: STAGE,
				closedAt,
				...written,
				...scope
			});
			const deal = await deals(ormType).findOneByIdString(id);

			expect(deal).toMatchObject(written);
			expect(new Date(deal.closedAt).toISOString()).toBe(closedAt.toISOString());
		});

		it('reads the links and the intake of a lead back as they were written', async () => {
			const lead = {
				name: `Lead ${ormType}`,
				socialLinks: [{ network: 'website', url: 'https://acme.example' }],
				intake: { channel: 'FORM', utm: { source: 'newsletter' } },
				annualRevenue: '1000000',
				leadScore: 40
			};

			const { id } = await contacts(ormType).create({ ...lead, ...scope });

			expect(await contacts(ormType).findOneByIdString(id)).toMatchObject(lead);
		});
	});

	describe.each(ORMS)('the lookup keys of a contact on %s', (ormType) => {
		it('are written with a new contact', async () => {
			const { id } = await contacts(ormType).create({
				name: 'Ruiz Logistics, S.L.',
				primaryPhone: '+34 600 000 000',
				contact: { website: 'https://www.ruiz.example/about', ...scope },
				...scope
			});

			expect(await keysOf(id)).toEqual({
				phoneKey: '34600000000',
				nameKey: 'ruiz logistics',
				websiteDomain: 'ruiz.example'
			});
		});

		it('follow an edit, and are cleared with the value', async () => {
			const { id } = await storedContact({ primaryPhone: '555' });

			await contacts(ormType).update(id, { name: 'North Mill Ltd', primaryPhone: '+1 555 0100' });
			if (ormType === 'typeorm') {
				// `update()` runs no subscriber on MikroORM, for these keys as for `emailKey`: see the save below.
				expect(await keysOf(id)).toMatchObject({ phoneKey: '15550100', nameKey: 'north mill' });
			}

			await contacts(ormType).create({ id, name: 'South Mill Ltd', primaryPhone: null, ...scope });
			expect(await keysOf(id)).toMatchObject({ phoneKey: null, nameKey: 'south mill' });
		});

		it('stay as they are in an edit of anything else', async () => {
			const { id } = await contacts(ormType).create({ name: 'The Mill', primaryPhone: '555 0100', ...scope });

			await contacts(ormType).create({ id, notes: 'Closed on Mondays', ...scope });

			expect(await keysOf(id)).toMatchObject({ phoneKey: '5550100', nameKey: 'the mill' });
		});

		it('follow the website when only the contact details are written', async () => {
			const { id, contactId } = await storedContact();

			await details(ormType).update(contactId, { website: 'shop.mill.example' });
			expect((await keysOf(id)).websiteDomain).toBe('shop.mill.example');

			await details(ormType).create({ id: contactId, website: 'https://mill.example', ...scope });
			expect((await keysOf(id)).websiteDomain).toBe('mill.example');

			await details(ormType).update(contactId, { city: 'Sofia' });
			expect((await keysOf(id)).websiteDomain).toBe('mill.example');

			await details(ormType).update(contactId, { website: null });
			expect((await keysOf(id)).websiteDomain).toBeNull();
		});

		it('move the change time of the contact with the website, and only then', async () => {
			const stamp = '2026-01-05 10:00:00.000';
			const { id, contactId } = await storedContact({ updatedAt: stamp, websiteDomain: 'mill.example' });
			const changedAt = async () =>
				(await dataSource.query(`SELECT "updatedAt" FROM "organization_contact" WHERE "id" = ?`, [id]))[0]
					.updatedAt;

			await details(ormType).update(contactId, { website: 'https://www.mill.example/about' });
			expect(await changedAt()).toBe(stamp);

			await details(ormType).update(contactId, { website: 'shop.mill.example' });
			expect(await changedAt()).not.toBe(stamp);
		});

		it('forget the website when the contact details are deleted', async () => {
			const stamp = '2026-01-05 10:00:00.000';
			const { id, contactId } = await storedContact({
				websiteDomain: 'mill.example',
				phoneKey: '555',
				updatedAt: stamp
			});

			await details(ormType).delete(contactId);

			expect(await keysOf(id)).toMatchObject({ websiteDomain: null, phoneKey: '555' });
			const [row] = await dataSource.query(
				`SELECT "contactId", "updatedAt" FROM "organization_contact" WHERE "id" = ?`,
				[id]
			);
			expect(row.contactId).toBeNull();
			expect(row.updatedAt).not.toBe(stamp);
		});

		it.each(['delete', 'softRemove'] as const)(
			'are undone with a %s that fails halfway, so that it can be repeated',
			async (method) => {
				const { id, contactId } = await storedContact({ websiteDomain: 'mill.example' });
				const live = () =>
					dataSource.query(`SELECT "id" FROM "contact" WHERE "id" = ? AND "deletedAt" IS NULL`, [contactId]);
				await dataSource.query(
					`CREATE TRIGGER "refuse_domain" BEFORE UPDATE OF "websiteDomain" ON "organization_contact"
						BEGIN SELECT RAISE(ABORT, 'refused'); END`
				);
				try {
					await expect(details(ormType)[method](contactId)).rejects.toThrow('refused');
				} finally {
					await dataSource.query(`DROP TRIGGER "refuse_domain"`);
				}
				expect(await live()).toHaveLength(1);
				expect((await keysOf(id)).websiteDomain).toBe('mill.example');

				await details(ormType)[method](contactId);

				expect(await live()).toHaveLength(0);
				expect((await keysOf(id)).websiteDomain).toBeNull();
			}
		);

		it('keep the website when the delete removes nothing', async () => {
			const own = await storedContact({ websiteDomain: 'mill.example' });
			const foreign = await storedContact({
				websiteDomain: 'mill.example',
				tenantId: OTHER_TENANT,
				organizationId: OTHER_ORG
			});

			expect(await details(ormType).delete(foreign.contactId)).toMatchObject({ affected: 0 });
			// Such as details in an organization the caller is confined out of: the base deletes no row.
			const base = Object.getPrototypeOf(loaded.Contact.Service.prototype);
			jest.spyOn(base, 'delete').mockResolvedValueOnce({ affected: 0 });
			await details(ormType).delete(own.contactId);

			const kept = await dataSource.query(`SELECT "id" FROM "contact" WHERE "id" = ?`, [foreign.contactId]);
			expect(kept).toHaveLength(1);
			expect((await keysOf(foreign.id)).websiteDomain).toBe('mill.example');
			expect((await keysOf(own.id)).websiteDomain).toBe('mill.example');
		});

		it('follow the website of a soft-deleted contact too, since it can be recovered', async () => {
			const { id, contactId } = await storedContact({ deletedAt: '2026-01-05 10:00:00.000' });

			await details(ormType).update(contactId, { website: 'mill.example' });
			expect((await keysOf(id)).websiteDomain).toBe('mill.example');

			await details(ormType).delete(contactId);
			expect((await keysOf(id)).websiteDomain).toBeNull();
		});

		it('forget the website while the contact details are soft-deleted', async () => {
			const { id, contactId } = await storedContact();
			await details(ormType).update(contactId, { website: 'mill.example' });

			await details(ormType).softRemove(contactId);
			expect((await keysOf(id)).websiteDomain).toBeNull();

			await details(ormType).softRecover(contactId);
			expect((await keysOf(id)).websiteDomain).toBe('mill.example');
		});

		describe('when two requests write the contact details at once', () => {
			/** Runs `other` once, after the details are written and before their domain is. */
			const afterTheDetailsAreWritten = (method: 'create' | 'update', other: () => Promise<unknown>) => {
				const base = Object.getPrototypeOf(loaded.Contact.Service.prototype);
				const write = base[method];
				jest.spyOn(base, method).mockImplementationOnce(async function (this: unknown, ...args: unknown[]) {
					const result = await write.apply(this, args);
					await other();
					return result;
				});
			};

			/** Runs `other` once, after `service` has read the website and right before it writes the domain. */
			const beforeTheDomainIsWritten = (service: any, other: () => Promise<unknown>) => {
				const [manager, method] =
					ormType === 'typeorm'
						? [service.typeOrmContactRepository.manager, 'update']
						: [service.mikroOrmContactRepository.getEntityManager(), 'nativeUpdate'];
				const write = manager[method];
				let ran = false;
				jest.spyOn(manager, method).mockImplementation(async (...args: unknown[]) => {
					if (!ran && args[0] === loaded.OrganizationContact.entity) {
						ran = true;
						await other();
					}
					return await write.apply(manager, args);
				});
				return () => ran;
			};

			it.each(['create', 'update'] as const)(
				'follow the website that was stored last, when it is stored right after this %s',
				async (method) => {
					const { id, contactId } = await storedContact();
					afterTheDetailsAreWritten(method, () =>
						details(ormType).update(contactId, { website: 'second.example' })
					);

					const website = 'first.example';
					await (method === 'create'
						? details(ormType).create({ id: contactId, website, ...scope })
						: details(ormType).update(contactId, { website }));

					expect((await keysOf(id)).websiteDomain).toBe('second.example');
				}
			);

			it('follow the website that was stored last, when it is stored while the domain is worked out', async () => {
				const { id, contactId } = await storedContact();
				const first = details(ormType);
				const interrupted = beforeTheDomainIsWritten(first, () =>
					details(ormType).update(contactId, { website: 'second.example' })
				);

				await first.update(contactId, { website: 'first.example' });

				expect(interrupted()).toBe(true);
				expect((await keysOf(id)).websiteDomain).toBe('second.example');
			});

			it('forget the website of details that are deleted while the domain is worked out', async () => {
				const { id, contactId } = await storedContact({ websiteDomain: 'mill.example' });
				const first = details(ormType);
				const interrupted = beforeTheDomainIsWritten(first, () => details(ormType).delete(contactId));

				await first.update(contactId, { website: 'first.example' });

				expect(interrupted()).toBe(true);
				expect((await keysOf(id)).websiteDomain).toBeNull();
			});
		});
	});

	// This service picks its ORM when it is loaded, here MikroORM; `public-organization.service.spec.ts` has the other.
	it('are not in the public list of an organization’s clients', async () => {
		const { id } = await storedContact({ leadScore: 90, ownerUserId: USER, nameKey: 'the mill' });
		const { entity, MikroOrmRepository } = loaded.OrganizationContact;
		const service = new loaded.PublicOrganizationService(
			undefined,
			undefined,
			undefined,
			new MikroOrmRepository(orm.em.fork(), entity),
			undefined,
			undefined
		);

		const { items, total } = await service.findPublicClientsByOrganization({ id });

		expect(total).toBe(1);
		const served = JSON.parse(JSON.stringify(items[0]));
		expect(served).toMatchObject({ id, name: 'The Mill' });
		expect(served).not.toHaveProperty('leadScore');
		expect(served).not.toHaveProperty('ownerUserId');
		expect(served).not.toHaveProperty('nameKey');
	});

	it.each(ORMS)('opens the comments of a deal of the caller’s tenant, and of no other, on %s', async (ormType) => {
		const [own, foreign] = [randomUUID(), randomUUID()];
		const row = { title: 'Pilot', probability: 1, stageId: STAGE };
		await insert('deal', { id: own, ...row, ...scope });
		await insert('deal', { id: foreign, ...row, tenantId: OTHER_TENANT, organizationId: OTHER_ORG });
		const policy = () => new loaded.DealCommentAccessPolicy(deals(ormType));

		expect(await policy().findAccessibleParent(own)).toEqual({ id: own, organizationId: ORG });
		expect(await policy().findAccessibleParent(foreign)).toBeNull();
		expect(await policy().findAccessibleParents([own, foreign])).toEqual([{ id: own, organizationId: ORG }]);
	});
});
