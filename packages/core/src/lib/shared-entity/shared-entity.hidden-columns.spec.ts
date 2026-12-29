// Must stay first: loads the entity graph before an entity is read (see user.create.handler.spec.ts).
import '../core/entities/internal';

import { BadRequestException } from '@nestjs/common';
import { DataSource, Table } from 'typeorm';
import { IShareRule } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { coreEntities } from '../core/entities';
import { TenantAwareCrudService } from '../core/crud';
import { ManagedEmployeeService } from '../employee/managed-employee.service';
import { MikroOrmSharedEntityRepository } from './repository/mikro-orm-shared-entity.repository';
import { TypeOrmSharedEntityRepository } from './repository/type-orm-shared-entity.repository';
import { SharedEntity } from './shared-entity.entity';
import { SharedEntityService } from './shared-entity.service';
import { SharedEntitySubscriber } from './shared-entity.subscriber';

/**
 * A share link answers a plain object to anyone who has it, so what the entities say about their hidden columns
 * (`select: false`, `@Exclude`) has to be applied by the share itself. Over the real entities and a real database: the
 * links are stored as an earlier version stored them, with every field their author named.
 */

const TENANT = '6a000000-0000-4000-8000-00000000000a';
const ORGANIZATION = '6a000000-0000-4000-8000-0000000000a1';
const PROJECT = '6a000000-0000-4000-8000-0000000000d1';
const MEMBER = '6a000000-0000-4000-8000-0000000000e1';
const EMPLOYEE = '6a000000-0000-4000-8000-0000000000e2';
const IMAGE = '6a000000-0000-4000-8000-0000000000f1';
const USER = '6a000000-0000-4000-8000-0000000000b1';
const PASSWORD_HASH = 'stored-password-hash';

const TABLES = ['SharedEntity', 'OrganizationProject', 'OrganizationProjectEmployee', 'ImageAsset', 'User'];
const SCOPE = { tenantId: TENANT, organizationId: ORGANIZATION };
const TIMEOUT = 5 * 60 * 1000;

describe('SharedEntityService: hidden columns on SQLite', () => {
	let dataSource: DataSource;
	let service: SharedEntityService;
	let stored = 0;

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: coreEntities,
			// Writes the share rules as text and reads them back, as in the application
			subscribers: [SharedEntitySubscriber],
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		const queryRunner = dataSource.createQueryRunner();
		for (const name of TABLES) {
			await queryRunner.createTable(Table.create(dataSource.getMetadata(name), dataSource.driver));
		}

		await dataSource.getRepository('ImageAsset').insert({
			...SCOPE,
			id: IMAGE,
			name: 'Logo',
			url: 'logo.png',
			storageProvider: 'LOCAL',
			externalProviderId: 'provider-asset-id'
		});
		await dataSource.getRepository('OrganizationProject').insert({
			...SCOPE,
			id: PROJECT,
			name: 'Website',
			billRateValue: 120,
			imageId: IMAGE
		});
		await dataSource.getRepository('OrganizationProjectEmployee').insert({
			...SCOPE,
			id: MEMBER,
			organizationProjectId: PROJECT,
			employeeId: EMPLOYEE,
			isManager: true,
			billRateValue: 95
		});
		await dataSource.getRepository('User').insert({
			id: USER,
			tenantId: TENANT,
			firstName: 'Ann',
			email: 'ann@example.com',
			hash: PASSWORD_HASH
		});

		service = new SharedEntityService(
			dataSource,
			new TypeOrmSharedEntityRepository(dataSource.getRepository(SharedEntity)),
			{} as unknown as MikroOrmSharedEntityRepository,
			{} as unknown as ManagedEmployeeService
		);
	}, TIMEOUT);

	afterAll(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	afterEach(() => jest.restoreAllMocks());

	/** What a visitor gets from a link stored with these rules, whatever they name. */
	async function openStoredLink(entity: string, entityId: string, shareRules: unknown): Promise<any> {
		stored += 1;
		const token = String(stored).padStart(32, '0');
		await dataSource.getRepository(SharedEntity).insert({ ...SCOPE, entity, entityId, token, shareRules } as any);
		return await service.getSharedEntityByToken(token);
	}

	it('leaves the client rate of a project out of a stored link, and keeps its other fields', async () => {
		const shared = await openStoredLink('OrganizationProject', PROJECT, { fields: ['name', 'billRateValue'] });

		expect(shared).toEqual({ name: 'Website' });
	});

	it("leaves a member's client rate out of a stored link, and keeps the member", async () => {
		const shared = await openStoredLink('OrganizationProject', PROJECT, {
			fields: ['name'],
			relations: { members: { fields: ['isManager', 'billRateValue'] } }
		});

		expect(shared).toEqual({ name: 'Website', members: [{ isManager: true }] });
	});

	it('leaves out a field that is not a name, such as a list holding a hidden one', async () => {
		const shared = await openStoredLink('User', USER, { fields: ['firstName', ['hash']] });

		expect(shared).toEqual({ firstName: 'Ann' });
		expect(JSON.stringify(shared)).not.toContain(PASSWORD_HASH);
	});

	it('answers an image a field names without the columns its own reads leave out', async () => {
		const shared = await openStoredLink('OrganizationProject', PROJECT, { fields: ['name', 'image'] });

		expect(shared.name).toBe('Website');
		expect(shared.image ?? {}).not.toHaveProperty('storageProvider');
		expect(shared.image ?? {}).not.toHaveProperty('externalProviderId');
	});

	describe('a new or edited share', () => {
		const share = (shareRules: unknown) =>
			service.create({ ...SCOPE, entity: 'OrganizationProject', entityId: PROJECT, shareRules } as any);

		beforeEach(() => {
			jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
			jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ORGANIZATION);
			jest.spyOn(RequestContext, 'hasAnyPermission').mockReturnValue(true);
			jest.spyOn(RequestContext, 'hasPermission').mockReturnValue(true);
			jest.spyOn(TenantAwareCrudService.prototype, 'create').mockResolvedValue({ id: 'share' } as any);
		});

		it.each([
			['on the record', { fields: ['name', 'billRateValue'] }],
			['on a relation', { fields: ['name'], relations: { members: { fields: ['billRateValue'] } } }]
		])('is refused when it names a hidden column %s, and the refusal names the field', async (_where, rules) => {
			const refused = share(rules);

			await expect(refused).rejects.toThrow(BadRequestException);
			await expect(refused).rejects.toThrow(/"billRateValue" of OrganizationProject\w* cannot be shared/);
			expect(TenantAwareCrudService.prototype.create).not.toHaveBeenCalled();
		});

		it('is refused when a field is not a name', async () => {
			await expect(share({ fields: [['billRateValue']] } as unknown as IShareRule)).rejects.toThrow(
				/must be a list of field names/
			);
		});

		it('is created when it names ordinary columns', async () => {
			const rules = { fields: ['name'], relations: { members: { fields: ['isManager'] } } };

			await expect(share(rules)).resolves.toEqual({ id: 'share' });
		});

		it('is refused on an edit that names a hidden column', async () => {
			jest.spyOn(service, 'findOneByIdString').mockResolvedValue({
				...SCOPE,
				id: 'share',
				entity: 'OrganizationProject',
				entityId: PROJECT,
				shareRules: { fields: ['name'] }
			} as any);
			const base = jest.spyOn(TenantAwareCrudService.prototype, 'update').mockResolvedValue({} as any);

			const edited = service.update('share', { shareRules: { fields: ['billRateValue'] } } as any);

			await expect(edited).rejects.toThrow(/"billRateValue" of OrganizationProject cannot be shared/);
			expect(base).not.toHaveBeenCalled();
		});
	});
});
