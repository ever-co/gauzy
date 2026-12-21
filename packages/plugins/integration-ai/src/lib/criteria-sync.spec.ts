import { GauzyAIService } from './gauzy-ai.service';

jest.mock('@apollo/client/core', () => ({
	gql: (parts: TemplateStringsArray) => parts.join(''),
	CombinedGraphQLErrors: { is: (error?: { errors?: unknown }) => Array.isArray(error?.errors) }
}));

const removed = (deletedCount: unknown) => ({ data: { deleteManyUpworkJobsSearchCriteria: { deletedCount } } });
const created = (rows: unknown[]) => ({ data: { createManyUpworkJobsSearchCriteria: rows } });
const success = created([{ id: 'new-a' }, { id: 'new-b' }]);
const errors = [{ message: 'private-upstream-error' }];

function fixture(deletion: object, creation: object = success) {
	const mutate = jest.fn().mockResolvedValueOnce(deletion).mockResolvedValueOnce(creation);
	const warn = jest.fn();
	const service = Object.assign(Object.create(GauzyAIService.prototype), {
		_client: { mutate },
		_logger: { warn },
		syncUser: async () => ({ id: 'user' }),
		syncEmployee: async () => ({ id: 'staff' })
	});
	const sync = (criteria = [{ keyword: 'private-a' }, { keyword: 'private-b' }]) =>
		service.syncGauzyEmployeeJobSearchCriteria({ user: {}, organization: {} }, criteria);
	return { mutate, warn, sync };
}

it.each<[string, object]>([
	['no result', {}],
	['missing count', removed(undefined)],
	['negative count', removed(-1)],
	['fractional count', removed(0.5)],
	['errors without data', { error: { errors } }],
	['partial data', { ...removed(1), error: { errors } }],
	['wire errors', { ...removed(1), errors }]
])('does not append to existing criteria after failed deletion (%s)', async (_case, deletion) => {
	const { mutate, warn, sync } = fixture(deletion);
	await expect(sync()).resolves.toBe(false);
	expect(mutate).toHaveBeenCalledTimes(1);
	expect(mutate.mock.calls[0][0]).toMatchObject({ errorPolicy: 'all' });
	expect(warn).toHaveBeenCalledTimes(1);
	expect(JSON.stringify(warn.mock.calls)).not.toContain('private-');
});

it.each<[string, object]>([
	['no result', {}],
	['no rows', created([])],
	['short result', created([{ id: 'first' }])],
	['missing id', created([{ id: 'first' }, {}])],
	['duplicate id', created([{ id: 'same' }, { id: 'same' }])],
	['errors without data', { error: { errors } }],
	['partial data', { ...success, error: { errors } }],
	['wire errors', { ...success, errors }]
])('does not report success after failed replacement (%s)', async (_case, creation) => {
	const { mutate, warn, sync } = fixture(removed(1), creation);
	await expect(sync()).resolves.toBe(false);
	expect(mutate).toHaveBeenCalledTimes(2);
	expect(warn).toHaveBeenCalledTimes(1);
	expect(JSON.stringify(warn.mock.calls)).not.toContain('private-');
});

it.each([0, 2])('replaces all requested criteria when %i old records were removed', async (count) => {
	const { mutate, sync } = fixture(removed(count));
	await expect(sync()).resolves.toBe(true);
	expect(mutate).toHaveBeenCalledTimes(2);
	expect(mutate.mock.calls[0][0]).toMatchObject({ errorPolicy: 'all' });
	expect(mutate.mock.calls[1][0]).toMatchObject({ errorPolicy: 'all' });
	expect(mutate.mock.calls[1][0].variables.input.upworkJobsSearchCriteria).toEqual([
		expect.objectContaining({ employeeId: 'staff', keyword: 'private-a' }),
		expect.objectContaining({ employeeId: 'staff', keyword: 'private-b' })
	]);
});

it('allows an empty replacement only after a confirmed deletion', async () => {
	const { mutate, sync } = fixture(removed(0));
	await expect(sync([])).resolves.toBe(true);
	expect(mutate).toHaveBeenCalledTimes(1);
	await expect(fixture({}).sync([])).resolves.toBe(false);
});
