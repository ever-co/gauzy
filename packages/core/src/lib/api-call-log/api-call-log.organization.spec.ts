// Must stay first: loads the entity graph before an entity is read (see user.create.handler.spec.ts).
import '../core/entities/internal';

import { EventEmitter } from 'node:events';
import { DataSource, Table } from 'typeorm';
import { coreEntities } from '../core/entities';
import { RequestContext } from '../core/context';
import { ApiCallLog } from './api-call-log.entity';
import { ApiCallLogMiddleware } from './api-call-log-middleware';
import { ApiCallLogService } from './api-call-log.service';
import { ApiCallLogSubscriber } from './api-call-log.subscriber';
import { TypeOrmApiCallLogRepository } from './repository/type-orm-api-call-log.repository';

const TIMEOUT = 5 * 60 * 1000;
const TENANT = '3c000000-0000-4000-8000-0000000000a1';
const OWN = '3c000000-0000-4000-8000-0000000000b1';
const OTHER = '3c000000-0000-4000-8000-0000000000b2';
const USER = '3c000000-0000-4000-8000-0000000000c1';

/** The organization of a call is what its header says. Over the real service and entity, on SQLite. */
describe('ApiCallLogMiddleware: the organization a call names', () => {
	let dataSource: DataSource;
	let service: ApiCallLogService;

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: coreEntities,
			// Turns the headers and bodies of a call into text, which is what SQLite stores
			subscribers: [ApiCallLogSubscriber],
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		// Only the tables a write of the log reads exist, so the keys that point at the others are not checked
		await dataSource.query('PRAGMA foreign_keys = OFF');
		const queryRunner = dataSource.createQueryRunner();
		for (const name of ['ApiCallLog', 'Organization', 'Tenant', 'User', 'UserOrganization']) {
			await queryRunner.createTable(Table.create(dataSource.getMetadata(name), dataSource.driver));
		}

		await dataSource.getRepository('User').insert({ id: USER, tenantId: TENANT });
		for (const id of [OWN, OTHER]) {
			const organization = { id, tenantId: TENANT, name: id, currency: 'USD', defaultValueDateType: 'TODAY' };
			await dataSource.getRepository('Organization').insert(organization);
		}
		await dataSource
			.getRepository('UserOrganization')
			.insert({ tenantId: TENANT, organizationId: OWN, userId: USER, isActive: true });

		const repository = new TypeOrmApiCallLogRepository(dataSource.getRepository(ApiCallLog));
		service = new ApiCallLogService(repository, {} as never);
	}, TIMEOUT);

	afterAll(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	beforeEach(async () => {
		await dataSource.query('DELETE FROM "api_call_log"');
		const user = { id: USER, tenantId: TENANT, lastOrganizationId: OWN };
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue(user as never);
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(USER);
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(false);
		jest.spyOn(RequestContext, 'hasPermission').mockReturnValue(false);
	});

	afterEach(() => jest.restoreAllMocks());

	/** Sends a call of a member through the middleware and answers what the log holds of it. */
	async function loggedCall(organizationId: string) {
		const response: any = new EventEmitter();
		response.statusCode = 200;
		response.write = () => true;
		response.end = () => response;
		const request: any = {
			method: 'POST',
			originalUrl: '/api/tasks',
			headers: { 'organization-id': organizationId, 'tenant-id': TENANT },
			body: {},
			user: { id: USER }
		};

		await new ApiCallLogMiddleware(service).use(request, response, () => undefined);
		const [storeCall] = response.listeners('finish');
		await storeCall();

		return await dataSource.query('SELECT "url", "tenantId", "organizationId", "userId" FROM "api_call_log"');
	}

	const call = { url: '/api/tasks', tenantId: TENANT, userId: USER };

	it("keeps the caller's own organization, as before", async () => {
		expect(await loggedCall(OWN)).toEqual([{ ...call, organizationId: OWN }]);
	});

	it('still logs a call that names another organization, without one', async () => {
		expect(await loggedCall(OTHER)).toEqual([{ ...call, organizationId: null }]);
	});
});
