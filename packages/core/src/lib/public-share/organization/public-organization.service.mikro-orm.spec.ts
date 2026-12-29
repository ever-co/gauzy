import { EntityCaseNamingStrategy, EntitySchema, MikroORM } from '@mikro-orm/core';
import { BetterSqliteDriver } from '@mikro-orm/better-sqlite';
import { instanceToPlain } from 'class-transformer';

jest.mock('../../core/entities/internal', () => ({}));
jest.mock('../../core/utils', () => ({
	...jest.requireActual('../../core/utils'),
	getORMType: () => 'mikro-orm'
}));
jest.mock('../../organization/repository/type-orm-organization.repository', () => ({}));
jest.mock('../../organization/repository/mikro-orm-organization.repository', () => ({}));
jest.mock('../../organization-contact/repository/type-orm-organization-contact.repository', () => ({}));
jest.mock('../../organization-contact/repository/mikro-orm-organization-contact.repository', () => ({}));
jest.mock('../../organization-project/repository/type-orm-organization-project.repository', () => ({}));
jest.mock('../../organization-project/repository/mikro-orm-organization-project.repository', () => ({}));

import { PublicOrganizationService } from './public-organization.service';

/**
 * The public page of an organization under MikroORM, on in-memory better-sqlite3.
 *
 * MikroORM hands out rows bound to their entity manager. The serializer of the public answers followed that link in
 * circles, and the page answered 500 "Maximum call stack size exceeded".
 */

class SpecTenant {
	id!: string;
	name?: string;
}

class SpecOrganization {
	id!: string;
	name?: string;
	profile_link?: string;
	taxId?: string;
	overview?: string;
	minimumProjectSize?: string;
	show_minimum_project_size?: boolean;
	tenant?: unknown;
}

class SpecContact {
	id!: string;
	name?: string;
	imageUrl?: string;
	primaryEmail?: string;
	primaryPhone?: string;
	budget?: number;
	organization?: unknown;
	organizationId?: string;
}

const text = { type: 'string', nullable: true } as const;

const schemas = [
	new EntitySchema<SpecTenant>({
		class: SpecTenant,
		tableName: 'spec_tenant',
		properties: { id: { type: 'string', primary: true }, name: text }
	}),
	new EntitySchema<SpecOrganization>({
		class: SpecOrganization,
		tableName: 'spec_organization',
		properties: {
			id: { type: 'string', primary: true },
			name: text,
			profile_link: text,
			taxId: text,
			overview: text,
			minimumProjectSize: text,
			show_minimum_project_size: { type: 'boolean', nullable: true },
			tenant: { kind: 'm:1', entity: () => SpecTenant, nullable: true, joinColumn: 'tenantId' } as any
		}
	}),
	new EntitySchema<SpecContact>({
		class: SpecContact,
		tableName: 'spec_contact',
		properties: {
			id: { type: 'string', primary: true },
			name: text,
			imageUrl: text,
			primaryEmail: text,
			primaryPhone: text,
			budget: { type: 'number', nullable: true },
			organization: { kind: 'm:1', entity: () => SpecOrganization, nullable: true, joinColumn: 'orgId' } as any,
			organizationId: { type: 'string', persist: false, nullable: true, fieldName: 'orgId' } as any
		}
	})
];

describe('PublicOrganizationService under MikroORM', () => {
	let orm: MikroORM<BetterSqliteDriver>;

	const buildService = () => {
		const em = orm.em.fork();
		const unused = {} as any;
		return new PublicOrganizationService(
			unused,
			em.getRepository(SpecOrganization) as any,
			unused,
			em.getRepository(SpecContact) as any,
			unused,
			unused
		);
	};

	beforeAll(async () => {
		orm = await MikroORM.init<BetterSqliteDriver>({
			driver: BetterSqliteDriver,
			dbName: ':memory:',
			entities: schemas,
			namingStrategy: EntityCaseNamingStrategy,
			autoJoinRefsForFilters: false,
			allowGlobalContext: true
		});
		await orm.schema.createSchema();
		const connection = orm.em.getConnection();
		await connection.execute(`INSERT INTO spec_tenant (id, name) VALUES ('t1', 'tenant')`);
		await connection.execute(
			`INSERT INTO spec_organization (id, name, profile_link, taxId, overview, minimumProjectSize, tenantId)
			 VALUES ('org1', 'Acme', 'acme', 'TAX-1', '<b>Hi</b><script>x()</script>', '5000', 't1')`
		);
		await connection.execute(
			`INSERT INTO spec_contact (id, name, imageUrl, primaryEmail, primaryPhone, budget, orgId)
			 VALUES ('c1', 'Mila', 'https://example.com/m.png', 'mila@example.com', '555-0100', 900, 'org1')`
		);
	});

	afterAll(async () => {
		await orm?.close(true);
	});

	it('answers a page the serializer of the public answers can walk, with its public fields only', async () => {
		const answered = await buildService().findOneByProfileLink({ profile_link: 'acme', id: 'org1' } as any, []);

		const sent = instanceToPlain(answered);

		expect(sent).toMatchObject({ id: 'org1', name: 'Acme', profile_link: 'acme' });
		expect(sent.overview).toContain('Hi');
		expect(sent.overview).not.toContain('script');
		expect(sent).not.toHaveProperty('taxId');
		expect(sent).not.toHaveProperty('tenant');
		expect(sent).not.toHaveProperty('minimumProjectSize');
	});

	it('answers a client by id, name and picture, never by address, phone or budget', async () => {
		const { items, total } = await buildService().findPublicClientsByOrganization({
			organizationId: 'org1'
		} as any);

		expect(total).toBe(1);
		expect(instanceToPlain(items)).toEqual([{ id: 'c1', name: 'Mila', imageUrl: 'https://example.com/m.png' }]);
	});
});
