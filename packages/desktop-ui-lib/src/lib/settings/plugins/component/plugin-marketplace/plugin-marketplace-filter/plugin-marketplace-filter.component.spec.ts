import { FormBuilder } from '@angular/forms';
import { PluginStatus } from '@gauzy/contracts';
import { NEVER } from 'rxjs';
import { IPluginFilter } from '../+state/stores/plugin-market.store';
import { FilterStrategyService } from '../services/filter-strategy.service';
import { ReactiveFilterStateService } from '../services/reactive-filter-state.service';
import { PluginMarketplaceFilterComponent } from './plugin-marketplace-filter.component';

describe('PluginMarketplaceFilterComponent', () => {
	let component: PluginMarketplaceFilterComponent;
	let emitted: IPluginFilter[];

	beforeEach(() => {
		jest.useFakeTimers();
		component = new PluginMarketplaceFilterComponent(
			new FormBuilder(),
			{ isLoading$: NEVER, activeCategories$: NEVER, hasNext$: NEVER } as any,
			{ dispatch: jest.fn() } as any,
			new FilterStrategyService(),
			new ReactiveFilterStateService(),
			{} as any
		);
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

	it('takes the free price as a filter, and the default range as none', () => {
		expect(after(() => component.selectStatus(PluginStatus.ACTIVE)).priceRange).toBeUndefined();
		expect(after(() => component.selectPriceCategory('free' as any)).priceRange).toEqual({ min: 0, max: 0 });
	});
});
