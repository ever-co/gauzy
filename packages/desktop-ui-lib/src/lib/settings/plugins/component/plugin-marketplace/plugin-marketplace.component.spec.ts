import { Actions } from '@ngneat/effects-ng';
import { EMPTY, of } from 'rxjs';
import { PluginMarketplaceEffects } from './+state/effects/plugin-marketplace.effect';
import { PluginMarketplaceQuery } from './+state/queries/plugin-marketplace.query';
import { PluginMarketplaceStore } from './+state/stores/plugin-market.store';
import { PluginMarketplaceComponent } from './plugin-marketplace.component';

describe('PluginMarketplaceComponent', () => {
	let component: PluginMarketplaceComponent;
	let store: PluginMarketplaceStore;
	const getAll = jest.fn();

	beforeEach(() => {
		jest.useFakeTimers();
		getAll.mockReset().mockReturnValue(of({ items: [{ id: 'p' }], total: 25 }));

		const actions = new Actions();
		store = new PluginMarketplaceStore();
		const none = {} as any;
		const effects = new PluginMarketplaceEffects(
			actions,
			store,
			none,
			none,
			{ getAll } as any,
			none,
			{ error: jest.fn() } as any,
			none,
			none,
			none
		);
		for (const effect of [
			effects.getAll$,
			effects.setFilters$,
			effects.applyFilters$,
			effects.clearFilters$,
			effects.reset$
		]) {
			(effect as any).sourceFn(actions).subscribe();
		}
		component = new PluginMarketplaceComponent(
			{ snapshot: { data: {} }, queryParams: EMPTY } as any,
			actions,
			store,
			new PluginMarketplaceQuery(store),
			none
		);
		component.ngOnInit();
		jest.advanceTimersByTime(1000);
		getAll.mockClear();
	});

	afterEach(() => {
		component.ngOnDestroy();
		jest.useRealTimers();
	});

	it('loads with the filters just chosen, not with the previous ones', () => {
		component.onFilterChange({ search: 'first' });
		jest.advanceTimersByTime(1000);
		component.onFilterChange({ search: 'second', sortBy: 'downloadCount' });
		jest.advanceTimersByTime(1000);

		expect(getAll.mock.calls.map(([{ search }]) => search)).toEqual(['first', 'second']);
		expect(getAll.mock.calls[1][0]).toMatchObject({ sortBy: 'downloadCount', sortDirection: 'DESC', skip: 1 });
	});

	it('loads the whole list again, once, after Clear', () => {
		component.onFilterChange({ search: 'first' });
		jest.advanceTimersByTime(1000);
		getAll.mockClear();
		// As the filter form does on Clear
		component.onClearFilters();
		component.onFilterChange({ sortBy: 'downloadCount', sortDirection: 'desc' });
		jest.advanceTimersByTime(1000);

		expect(getAll).toHaveBeenCalledTimes(1);
		expect(getAll.mock.calls[0][0]).toMatchObject({ sortBy: 'downloadCount', sortDirection: 'DESC', skip: 1 });
		expect(getAll.mock.calls[0][0].search).toBeUndefined();
	});

	it('keeps the total of the API while paging', () => {
		component.loadMore();
		component.loadMore();
		component.loadMore();

		// 25 plugins by 10: the pages 2 and 3, and no page 4
		expect(getAll.mock.calls.map(([{ skip }]) => skip)).toEqual([2, 3]);
		expect(store.getValue().count).toBe(25);
	});
});
