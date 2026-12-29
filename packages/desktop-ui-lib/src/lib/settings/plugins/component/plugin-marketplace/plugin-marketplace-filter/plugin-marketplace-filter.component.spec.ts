import { FormBuilder } from '@angular/forms';
import { PluginStatus } from '@gauzy/contracts';
import { NEVER } from 'rxjs';
import { IPluginFilter } from '../+state/stores/plugin-market.store';
import { FilterStrategyService } from '../services/filter-strategy.service';
import { ReactiveFilterStateService } from '../services/reactive-filter-state.service';
import { PluginMarketplaceFilterComponent } from './plugin-marketplace-filter.component';

/** The filter form on a filter state, which outlives it: the state is provided in root. */
const createComponent = (state: ReactiveFilterStateService) =>
	new PluginMarketplaceFilterComponent(
		new FormBuilder(),
		{ isLoading$: NEVER, activeCategories$: NEVER, hasNext$: NEVER } as any,
		{ dispatch: jest.fn() } as any,
		new FilterStrategyService(),
		state,
		{} as any
	);

describe('PluginMarketplaceFilterComponent', () => {
	let component: PluginMarketplaceFilterComponent;
	let state: ReactiveFilterStateService;
	let emitted: IPluginFilter[];

	beforeEach(() => {
		jest.useFakeTimers();
		state = new ReactiveFilterStateService();
		component = createComponent(state);
		emitted = [];
		// A copy: a filter changed in place afterwards must not pass for one emitted
		component.filterChange.subscribe((filter) => emitted.push(JSON.parse(JSON.stringify(filter))));
		component.ngOnInit();
		jest.advanceTimersByTime(1000);
	});

	afterEach(() => {
		component.ngOnDestroy();
		jest.useRealTimers();
	});

	/** Runs a change and answers the last filter emitted once everything has settled. */
	const after = (change: () => void) => {
		change();
		jest.advanceTimersByTime(1000);
		return emitted[emitted.length - 1];
	};

	it('emits the selected categories', () => {
		expect(after(() => component.selectCategory('c1')).categories).toEqual(['c1']);
		expect(component.isCategorySelected('c1')).toBe(true);
		expect(after(() => component.selectCategory('c1')).categories).toBeUndefined();
	});

	it('emits every change of a multiple choice, not only the first', () => {
		expect(after(() => component.selectStatus(PluginStatus.ACTIVE)).status).toEqual([PluginStatus.ACTIVE]);
		expect(after(() => component.selectStatus(PluginStatus.INACTIVE)).status).toEqual([
			PluginStatus.ACTIVE,
			PluginStatus.INACTIVE
		]);
		expect(after(() => component.selectStatus(PluginStatus.ACTIVE)).status).toEqual([PluginStatus.INACTIVE]);
	});

	it('keeps every choice of a quick series of them', () => {
		component.selectStatus(PluginStatus.ACTIVE);
		jest.advanceTimersByTime(550);
		component.selectStatus(PluginStatus.INACTIVE);
		// The filter state gives the first choice back about here
		jest.advanceTimersByTime(100);

		expect(after(() => component.selectStatus(PluginStatus.ARCHIVED)).status).toEqual([
			PluginStatus.ACTIVE,
			PluginStatus.INACTIVE,
			PluginStatus.ARCHIVED
		]);
	});

	it('keeps what is typed right after a choice', () => {
		component.selectStatus(PluginStatus.ACTIVE);
		// The form has given its filter to the state, which gives it back while the word is being typed
		jest.advanceTimersByTime(350);
		for (const letter of 'time') {
			component.filterForm.patchValue({ search: component.filterForm.value.search + letter });
			jest.advanceTimersByTime(100);
		}
		expect(component.filterForm.value.search).toBe('time');
		expect(after(() => undefined)).toMatchObject({ search: 'time', status: [PluginStatus.ACTIVE] });
	});

	it('keeps a space typed between two words', () => {
		for (const text of ['time ', 'tracker']) {
			after(() => component.filterForm.patchValue({ search: component.filterForm.value.search + text }));
		}
		expect(component.filterForm.value.search).toBe('time tracker');
		expect(emitted.map(({ search }) => search)).toEqual(['time', 'time tracker']);
	});

	it('keeps what is chosen as soon as the marketplace opens', () => {
		const opened = createComponent(new ReactiveFilterStateService());
		opened.ngOnInit();
		jest.advanceTimersByTime(50);
		opened.filterForm.patchValue({ sortBy: 'name', sortDirection: 'asc', priceRange: { min: 0, max: 0 } });
		jest.advanceTimersByTime(1000);

		expect(opened.filterForm.value).toMatchObject({
			sortBy: 'name',
			sortDirection: 'asc',
			priceRange: { min: 0, max: 0 }
		});
		opened.ngOnDestroy();
	});

	describe('Clear', () => {
		const cleared = { sortBy: 'downloadCount', sortDirection: 'desc' };

		beforeEach(() => {
			after(() => component.selectStatus(PluginStatus.ACTIVE));
			after(() => component.filterForm.patchValue({ search: 'time', sortBy: 'name', sortDirection: 'asc' }));
		});

		it('shows the sort order it applies', () => {
			expect(after(() => component.clearAllFilters())).toEqual(cleared);
			expect(component.filterForm.value).toMatchObject({ ...cleared, search: '', status: [] });
			expect(component.activeFiltersCount$.value).toBe(0);
		});

		it('tells the marketplace to drop its filters before it gives the new one', () => {
			const calls: string[] = [];
			component.clearFilters.subscribe(() => calls.push('clear'));
			component.filterChange.subscribe(() => calls.push('filter'));
			after(() => component.clearAllFilters());

			expect(calls).toEqual(['clear', 'filter']);
		});

		it('keeps what is typed right after it', () => {
			component.clearAllFilters();
			jest.advanceTimersByTime(100);

			expect(after(() => component.filterForm.patchValue({ search: 'tracker' }))).toEqual({
				...cleared,
				search: 'tracker'
			});
			expect(component.filterForm.value).toMatchObject({ ...cleared, search: 'tracker', status: [] });
		});

		it('applies the only filter there was again when it is typed right after it', () => {
			after(() => component.clearAllFilters());
			after(() => component.filterForm.patchValue({ search: 'time' }));
			component.clearAllFilters();
			jest.advanceTimersByTime(100);

			expect(after(() => component.filterForm.patchValue({ search: 'time' }))).toEqual({
				...cleared,
				search: 'time'
			});
		});
	});

	it('shows the filters still applied when the marketplace is opened again', () => {
		const from = new Date('2026-01-01T00:00:00.000Z');
		after(() => component.filterForm.patchValue({ priceRange: { min: 0, max: 0 }, dateRange: { from } }));
		component.ngOnDestroy();

		const reopened = createComponent(state);
		let hasActiveFilters = false;
		reopened.ngOnInit();
		reopened.hasActiveFilters$.subscribe((active) => (hasActiveFilters = active));

		expect(reopened.filterForm.value).toMatchObject({
			priceRange: { min: 0, max: 0 },
			dateRange: { from, to: null }
		});
		expect(hasActiveFilters).toBe(true);
		reopened.ngOnDestroy();
	});

	it('shows a filter set from outside the form', () => {
		after(() => component.selectStatus(PluginStatus.ACTIVE));
		after(() => state.updateFilter({ status: undefined, author: 'ever' }));

		expect(component.filterForm.value).toMatchObject({ status: [], author: 'ever' });
	});

	it('keeps offering the licenses the filtered plugins no longer carry', () => {
		const show = (...licenses: string[]) => {
			component.plugins = licenses.map((license) => ({ license, author: 'ever' })) as any;
			component.ngOnChanges({ plugins: { firstChange: false } as any });
		};
		show('MIT', 'Apache-2.0');
		show('MIT');

		expect(component.licenseOptions).toEqual(['Apache-2.0', 'MIT']);
		expect(component.authorOptions).toEqual(['ever']);
	});

	it('takes the free price as a filter, and the default range as none', () => {
		expect(after(() => component.selectStatus(PluginStatus.ACTIVE)).priceRange).toBeUndefined();
		expect(after(() => component.selectPriceCategory('free' as any)).priceRange).toEqual({ min: 0, max: 0 });
	});
});
