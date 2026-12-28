// `@gauzy/ui-core/core` is replaced at the module boundary: its barrel boots the app's whole service graph, and this
// suite needs only the classes as injection tokens.
jest.mock('@gauzy/ui-core/core', () => ({
	Store: class Store {},
	ToastrService: class ToastrService {},
	CountryService: class CountryService {},
	CurrencyService: class CurrencyService {}
}));

import { PermissionsEnum } from '@gauzy/contracts';
import { Refusal, TaxHarness, TaxRoutes } from '../../../testing/tax-harness';
import { ITaxCategory } from '../../tax-ui.models';
import { TaxCategoriesPageComponent } from './tax-categories-page.component';

const LIST = 'GET /tax-categories/pagination';
const owner = { organizationId: 'org-1', tenantId: 'tenant-1' };

const category = (id: string, overrides: Partial<ITaxCategory> = {}): ITaxCategory => ({
	id,
	name: `Category ${id}`,
	code: id.toUpperCase(),
	isDefault: false,
	...overrides
});

const listOf = (...items: ITaxCategory[]) => ({ items, total: items.length });

/** Settings → Tax categories. */
describe('TaxCategoriesPageComponent', () => {
	let page: TaxHarness<TaxCategoriesPageComponent>;

	function render(routes: TaxRoutes, permissions = [PermissionsEnum.TAX_CATEGORIES_EDIT]) {
		page = new TaxHarness();
		page.visitor.permissions = permissions;
		return page.render(TaxCategoriesPageComponent, routes);
	}

	const rows = () => {
		const list = page.element('list')?.nativeElement as HTMLElement | undefined;
		return [...(list?.querySelectorAll('tbody tr') ?? [])].map((row) => row.getAttribute('data-test'));
	};

	it('lists the live categories by name and marks the default one', () => {
		render({ [LIST]: listOf(category('b'), category('a', { isDefault: true })) });
		expect(rows()).toEqual(['row-a', 'row-b']);
		expect(page.has('row-a is-default')).toBe(true);
		expect(page.has('row-b is-default')).toBe(false);
		expect(page.has('show-deleted')).toBe(false);
	});

	it('shows the deleted ones on request, last, with nothing to do but restore them', () => {
		render({ [LIST]: listOf(category('a', { deletedAt: '2026-05-01T00:00:00.000Z' }), category('b')) });
		expect(rows()).toEqual(['row-b']);
		page.tick('show-deleted');
		expect(rows()).toEqual(['row-b', 'row-a']);
		expect(page.has('row-a recover')).toBe(true);
		expect(page.has('row-a open')).toBe(false);
		expect(page.has('row-a delete')).toBe(false);
	});

	it.each([
		[404, 'unavailable'],
		[403, 'forbidden']
	])('says why it is empty when the API answers %i', (status, mark) => {
		render({ [LIST]: new Refusal(status) });
		expect(page.has(mark)).toBe(true);
		expect(page.has('new')).toBe(false);
	});

	it('offers another try after a failure', () => {
		render({ [LIST]: new Refusal(500) });
		expect(page.has('load-error')).toBe(true);
		page.backend.routes[LIST] = listOf(category('a'));
		page.click('retry');
		expect(rows()).toEqual(['row-a']);
	});

	it('explains an organization without categories', () => {
		render({ [LIST]: listOf() });
		expect(page.text('empty')).toContain('TAX_ENGINE.CATEGORIES.EMPTY_HINT');
	});

	it('someone who may only view opens a locked form and can change nothing', () => {
		render({ [LIST]: listOf(category('a')) }, []);
		expect(page.has('new')).toBe(false);
		expect(page.has('row-a delete')).toBe(false);
		page.click('row-a open');
		expect(page.has('save')).toBe(false);
		expect(page.element('name')?.nativeElement.closest('fieldset').disabled).toBe(true);
		page.submit();
		expect(page.backend.writes()).toEqual([]);
	});

	it('creates a category from the fields that were filled in, and reads the list again', () => {
		render({ [LIST]: listOf(), 'POST /tax-categories': category('new') });
		page.click('new').type('name', ' Reduced ').type('code', 'REDUCED').tick('default');
		page.backend.routes[LIST] = listOf(category('new'));
		page.submit();
		expect(page.backend.writes()).toEqual([
			{ route: 'POST /tax-categories', body: { name: 'Reduced', code: 'REDUCED', isDefault: true, ...owner } }
		]);
		expect(page.toasts).toEqual(['TAX_ENGINE.COMMON.SAVED']);
		expect(page.has('editor')).toBe(false);
		expect(rows()).toEqual(['row-new']);
	});

	it('sends nothing while a required field is empty, and clears the error as it is filled in', () => {
		render({ [LIST]: listOf() });
		page.click('new').submit();
		expect(page.text('error-tax-category-name')).toBe('TAX_ENGINE.ERRORS.REQUIRED');
		expect(page.text('error-tax-category-code')).toBe('TAX_ENGINE.ERRORS.REQUIRED');
		expect(page.has('invalid')).toBe(true);
		page.type('name', 'Standard').type('code', 'STANDARD');
		expect(page.has('invalid')).toBe(false);
		expect(page.backend.writes()).toEqual([]);
	});

	it('an edit names only what changed, so what the form does not show is kept', () => {
		render({
			[LIST]: listOf(category('a', { description: 'Goods' })),
			'PUT /tax-categories/a': category('a')
		});
		page.click('row-a open').type('description', '').submit();
		expect(page.backend.writes()).toEqual([
			{ route: 'PUT /tax-categories/a', body: { description: null, ...owner } }
		]);
	});

	it('an edit that changed nothing writes nothing', () => {
		render({ [LIST]: listOf(category('a')) });
		page.click('row-a open').submit();
		expect(page.backend.writes()).toEqual([]);
		expect(page.has('editor')).toBe(false);
	});

	it('keeps the form open with the reason when the API refuses', () => {
		const reason = 'A tax category with the code "A" already exists in this organization.';
		render({ [LIST]: listOf(), 'POST /tax-categories': new Refusal(400, reason) });
		page.click('new').type('name', 'Again').type('code', 'A').submit();
		expect(page.text('save-error')).toBe(reason);
		expect(page.toasts).toEqual([]);
		page.backend.routes['POST /tax-categories'] = category('b');
		page.type('code', 'B').submit();
		expect(page.backend.writes().at(-1)?.body).toMatchObject({ name: 'Again', code: 'B' });
		expect(page.has('editor')).toBe(false);
	});

	it('asks before it deletes', () => {
		render({ [LIST]: listOf(category('a')), 'DELETE /tax-categories/a': {} });
		page.click('row-a delete').click('row-a keep');
		expect(page.backend.writes()).toEqual([]);
		page.click('row-a delete').click('row-a confirm-delete');
		expect(page.backend.writes().map(({ route }) => route)).toEqual(['DELETE /tax-categories/a']);
		expect(page.toasts).toEqual(['TAX_ENGINE.COMMON.DELETED']);
	});

	it('leaves the list of another organization alone when an earlier action answers late', () => {
		let reads = 0;
		render({
			[LIST]: () => (reads++, listOf(category('a'))),
			'DELETE /tax-categories/a': () => {
				page.visitor.organization$.next({ id: 'org-2', tenantId: 'tenant-1' });
				page.fixture.componentInstance.busyId.set('of-the-new-list');
				return {};
			}
		});
		page.click('row-a delete').click('row-a confirm-delete');
		expect(page.fixture.componentInstance.busyId()).toBe('of-the-new-list');
		// Once for each organization, and not again for the action.
		expect(reads).toBe(2);
		expect((page.element('new')?.nativeElement as HTMLButtonElement).disabled).toBe(true);
	});

	it('restores a deleted category', () => {
		const deletedAt = '2026-05-01T00:00:00.000Z';
		render({ [LIST]: listOf(category('a', { deletedAt })), 'PUT /tax-categories/a/recover': {} });
		page.tick('show-deleted').click('row-a recover');
		expect(page.backend.writes().map(({ route }) => route)).toEqual(['PUT /tax-categories/a/recover']);
		expect(page.toasts).toEqual(['TAX_ENGINE.COMMON.RECOVERED']);
	});

	it.each([
		['its code is in use again', { code: 'B' }, {}, 'TAX_ENGINE.ERRORS.CODE_TAKEN'],
		['another one is the default now', { isDefault: true }, { isDefault: true }, 'TAX_ENGINE.ERRORS.DEFAULT_TAKEN']
	])('does not restore one when %s', (_, deleted, live, reason) => {
		const deletedAt = '2026-05-01T00:00:00.000Z';
		render({ [LIST]: listOf(category('a', { deletedAt, ...deleted }), category('b', live)) });
		page.tick('show-deleted').click('row-a recover');
		expect(page.text('action-error')).toContain(reason);
		expect(page.backend.writes()).toEqual([]);
	});

	it('follows the organization the user switches to', () => {
		render({ [LIST]: listOf(category('a')) });
		page.click('row-a open');
		page.backend.routes[LIST] = listOf(category('z'));
		page.visitor.organization$.next({ id: 'org-2', tenantId: 'tenant-1' });
		page.settle();
		expect(page.has('editor')).toBe(false);
		expect(rows()).toEqual(['row-z']);
		const asked = decodeURIComponent(page.backend.calls.at(-1)?.request.params.toString() ?? '');
		expect(asked).toContain('where[organizationId]=org-2');
	});
});
