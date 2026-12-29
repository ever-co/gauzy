let mockOnPostgres = false;
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	isPostgres: () => mockOnPostgres
}));

import '../../core/entities/internal';

import { asTenantUser, createTenantFixture } from '../../core/testing/tenant-isolation/tenant-isolation.fixtures';
import { MultiORMEnum } from '../../core/utils';
import { TaskStatusService } from './status.service';

/**
 * On TypeORM + PostgreSQL the statuses are listed with raw Knex, which answers the text column of the customer labels
 * as the JSON string it stores. The list answers them as an object there too, as every other database and ORM does.
 */
describe('TaskStatusService.fetchAll on TypeORM + PostgreSQL — customer labels', () => {
	const fixture = createTenantFixture();
	const customerLabels = { en: 'Over to you', 'en-GB': 'Your turn' };

	let restore: () => void;
	let service: TaskStatusService;

	beforeEach(() => {
		({ restore } = asTenantUser(fixture));
		mockOnPostgres = true;
		const rows = [
			{ id: 'waiting', isWaiting: true, customerLabels: JSON.stringify(customerLabels) },
			{ id: 'open', isWaiting: false, customerLabels: null },
			{ id: 'edited-by-hand', isWaiting: false, customerLabels: 'Over to you' }
		];
		const builder = { modify: jest.fn(), where: jest.fn(), whereNull: jest.fn() };
		// `modify` hands the builder to the callback; awaiting its result lists the rows, `.first()` gives the first
		builder.modify.mockImplementation((callback: (qb: unknown) => void) => {
			callback(builder);
			return Object.assign(Promise.resolve(rows), { first: () => Promise.resolve(rows[0]) });
		});
		service = new TaskStatusService(
			{ metadata: { tableName: 'task_status' } } as never,
			{} as never,
			jest.fn(() => builder) as never
		);
		jest.spyOn(service, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
	});

	afterEach(() => {
		mockOnPostgres = false;
		restore();
		jest.restoreAllMocks();
	});

	it('answers them as an object, and none for a status without them or with a text that is no JSON', async () => {
		const { items, total } = await service.fetchAll({
			tenantId: fixture.tenantId,
			organizationId: fixture.organizationId
		});

		expect(total).toBe(3);
		expect(items.map((status) => [status.id, status.isWaiting, status.customerLabels])).toEqual([
			['waiting', true, customerLabels],
			['open', false, null],
			['edited-by-hand', false, null]
		]);
	});
});
