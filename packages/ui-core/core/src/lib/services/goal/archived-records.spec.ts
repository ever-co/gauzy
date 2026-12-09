import { HttpClient, HttpParams } from '@angular/common/http';
import { of } from 'rxjs';
import { findArchivedRecords } from './archived-records';

describe('findArchivedRecords', () => {
	const row = (id: number, archived: boolean) => ({ id: `${id}`, deletedAt: archived ? new Date() : null });
	const httpOf = (rows: unknown[]) => {
		const get = jest.fn((_url: string, { params }: { params: HttpParams }) => {
			const take = Number(params.get('take'));
			const skip = Number(params.get('skip'));
			return of({ items: rows.slice((skip - 1) * take, skip * take), total: rows.length });
		});
		return { get, http: { get } as unknown as HttpClient };
	};
	const scope = { organizationId: 'org-1', tenantId: 'tenant-1' };

	it('keeps the archived rows of every page', async () => {
		const rows = Array.from({ length: 205 }, (_, index) => row(index, index % 100 === 4));
		const { get, http } = httpOf(rows);

		const records = await findArchivedRecords<any>(http, '/api/goal-kpi', scope, ['lead']);

		expect(records.map(({ id }) => id)).toEqual(['4', '104', '204']);
		expect(get).toHaveBeenCalledTimes(3);

		const [url, { params }] = get.mock.calls[0];
		expect(url).toBe('/api/goal-kpi/pagination');
		expect(params.get('withDeleted')).toBe('true');
		expect(params.get('where[organizationId]')).toBe('org-1');
		expect(params.get('where[tenantId]')).toBe('tenant-1');
		expect(params.get('relations[0]')).toBe('lead');
	});

	it('reads one page when there is nothing', async () => {
		const { get, http } = httpOf([]);
		expect(await findArchivedRecords<any>(http, '/api/goal-kpi', scope)).toEqual([]);
		expect(get).toHaveBeenCalledTimes(1);
	});
});
