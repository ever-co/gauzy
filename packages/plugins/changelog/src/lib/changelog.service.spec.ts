// The service needs only these from the kernel; the real barrel boots the whole platform.
jest.mock('@gauzy/core', () => {
	const decorator = () => () => undefined;
	class CrudService {
		static readonly paginate = jest.fn();
		static readonly countBy = jest.fn();

		constructor(readonly typeOrmRepository: unknown) {}

		async paginate(options: unknown) {
			return CrudService.paginate(options);
		}

		async countBy(where: unknown) {
			return CrudService.countBy(where);
		}
	}
	class TenantOrganizationBaseEntity {}
	class MikroOrmBaseEntityRepository {}
	return {
		CrudService,
		TenantOrganizationBaseEntity,
		MikroOrmBaseEntityRepository,
		MultiORMEntity: decorator,
		MultiORMColumn: decorator
	};
});

import { CrudService } from '@gauzy/core';
import { ChangelogService } from './changelog.service';

const base = CrudService as unknown as { paginate: jest.Mock; countBy: jest.Mock };

const named = (...names: string[]) => names.map((propertyName) => ({ propertyName }));

const metadata = {
	columns: named('id', 'title', 'date', 'isFeature', 'platform', 'createdAt', 'tenantId', 'createdByUserId'),
	relations: named('tenant', 'organization', 'createdByUser', 'updatedByUser')
};

describe('ChangelogService reads the entries of every tenant, never the rows they are linked to', () => {
	let service: ChangelogService;

	beforeEach(() => {
		base.paginate.mockReset().mockResolvedValue({ items: [], total: 0 });
		base.countBy.mockReset().mockResolvedValue(0);
		service = new ChangelogService({ metadata } as any, {} as any);
	});

	it('loads no relation for a page, however it is asked for', async () => {
		await service.paginate({
			relations: ['createdByUser', 'tenant.organizations'],
			select: { createdByUser: { email: true } },
			loadRelationIds: true
		} as any);

		const [options] = base.paginate.mock.calls[0];
		expect(options).not.toHaveProperty('relations');
		expect(options).not.toHaveProperty('select');
		expect(options).not.toHaveProperty('loadRelationIds');
	});

	it('filters and orders a page by the columns of the entry only', async () => {
		await service.paginate({
			where: { isFeature: true, createdByUser: { email: 'ann@example.com' } },
			order: { date: 'DESC', tenant: { name: 'ASC' } }
		} as any);

		const [options] = base.paginate.mock.calls[0];
		expect(options.where).toEqual({ isFeature: true });
		expect(options.order).toEqual({ date: 'DESC' });
	});

	it('applies the same rule to every alternative of a filter', async () => {
		await service.paginate({ where: [{ platform: 'gauzy' }, { tenant: { name: 'Acme' } }] } as any);

		expect(base.paginate.mock.calls[0][0].where).toEqual([{ platform: 'gauzy' }, {}]);
	});

	it('keeps the paging and the filters of the entry as they were asked for', async () => {
		await service.paginate({ where: { platform: 'ever-teams' }, skip: 2, take: 5 } as any);

		expect(base.paginate).toHaveBeenCalledWith(
			expect.objectContaining({ where: { platform: 'ever-teams' }, skip: 2, take: 5 })
		);
	});

	it('counts by the columns of the entry only', async () => {
		await service.countBy({ platform: 'gauzy', createdByUser: { email: 'ann@example.com' } } as any);

		expect(base.countBy).toHaveBeenCalledWith({ platform: 'gauzy' });
	});
});
