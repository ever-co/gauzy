import { Component, EventEmitter, Input, OnChanges, OnDestroy, OnInit, Output, type SimpleChanges, ChangeDetectionStrategy } from '@angular/core';
import { FormBuilder, FormGroup, FormsModule, ReactiveFormsModule } from '@angular/forms';
import { IPlugin, ITag, PluginStatus, PluginType } from '@gauzy/contracts';
import { Actions } from '@ngneat/effects-ng';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import {
	BehaviorSubject,
	Observable,
	combineLatest,
	debounceTime,
	distinctUntilChanged,
	filter,
	map,
	startWith,
	tap
} from 'rxjs';
import { PluginCategoryActions, PluginCategoryQuery } from '../+state';
import { PluginMarketplaceUtilsService } from '../plugin-marketplace-utils.service';
import { IPluginFilter } from '../+state/stores/plugin-market.store';
import { FilterStrategyService } from '../services/filter-strategy.service';
import { ReactiveFilterStateService } from '../services/reactive-filter-state.service';
import { NbIconModule, NbBadgeModule, NbButtonModule, NbTooltipModule, NbFormFieldModule, NbInputModule, NbOptionModule, NbSelectModule, NbButtonGroupModule, NbSpinnerModule, NbCheckboxModule, NbTagModule, NbDatepickerModule } from '@nebular/theme';
import { AsyncPipe, TitleCasePipe } from '@angular/common';

interface IPriceRange {
	min: number;
	max: number;
}

/** The price range the form starts with, which filters nothing. */
const DEFAULT_PRICE_RANGE: IPriceRange = { min: 0, max: 1000 };

interface IDateRange {
	from?: Date;
	to?: Date;
}

interface ICategoryOption {
	value: string;
	label: string;
	icon: string;
	count?: number;
}

interface IFilterSection {
	id: string;
	label: string;
	icon: string;
	expanded: boolean;
	visible: boolean;
}

enum PluginSortOption {
	NAME = 'name',
	DOWNLOADS = 'downloadCount',
	UPLOAD_DATE = 'uploadedAt',
	LAST_UPDATED = 'updatedAt',
	AUTHOR = 'author',
	STATUS = 'status'
}

enum PluginPriceCategory {
	FREE = 'free',
	FREEMIUM = 'freemium',
	PAID = 'paid',
	ENTERPRISE = 'enterprise'
}

@UntilDestroy()
@Component({
    selector: 'lib-plugin-marketplace-filter',
    templateUrl: './plugin-marketplace-filter.component.html',
    styleUrls: ['./plugin-marketplace-filter.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    imports: [NbIconModule, NbBadgeModule, NbButtonModule, NbTooltipModule, FormsModule, ReactiveFormsModule, NbFormFieldModule, NbInputModule, NbOptionModule, NbSelectModule, NbButtonGroupModule, NbSpinnerModule, NbCheckboxModule, NbTagModule, NbDatepickerModule, AsyncPipe, TitleCasePipe]
})
export class PluginMarketplaceFilterComponent implements OnInit, OnChanges, OnDestroy {
	@Input() plugins: IPlugin[] = [];
	@Input() availableTags: ITag[] = [];
	@Input() isLoading: boolean = false;
	@Input() totalCount: number = 0;
	@Input() showAdvanced: boolean = false;
	@Input() isMobile: boolean = false;

	@Output() filterChange = new EventEmitter<IPluginFilter>();
	@Output() clearFilters = new EventEmitter<void>();
	@Output() toggleAdvanced = new EventEmitter<boolean>();

	// Form and state
	public filterForm: FormGroup;
	public isCollapsed$ = new BehaviorSubject<boolean>(false);
	public activeFiltersCount$ = new BehaviorSubject<number>(0);
	public filterSections: IFilterSection[] = [];
	/** The last filter this form gave the filter state. */
	private ownFilter?: IPluginFilter;

	// Filter options
	public categoryOptions: ICategoryOption[] = [];
	public hasCategoriesLoaded: boolean = false;
	public isCategoriesLoading: boolean = false;
	public statusOptions = Object.values(PluginStatus);
	public typeOptions = Object.values(PluginType);
	public sortOptions = Object.values(PluginSortOption);
	public priceCategories = Object.values(PluginPriceCategory);
	public licenseOptions: string[] = [];
	public authorOptions: string[] = [];

	// Computed observables
	public filteredPluginsCount$: Observable<number>;
	public hasActiveFilters$: Observable<boolean>;
	public searchSuggestions$: Observable<string[]>;

	// Enums for template access
	public PluginSortOption = PluginSortOption;
	public PluginStatus = PluginStatus;
	public PluginType = PluginType;
	public PluginPriceCategory = PluginPriceCategory;

	constructor(
		private readonly formBuilder: FormBuilder,
		private readonly pluginCategoryQuery: PluginCategoryQuery,
		private readonly actions: Actions,
		private readonly filterStrategyService: FilterStrategyService,
		private readonly reactiveFilterService: ReactiveFilterStateService,
		private readonly utils: PluginMarketplaceUtilsService
	) {
		this.initializeForm();
		this.setupFilterSections();
		this.setupComputedObservables();
	}

	ngOnInit(): void {
		this.setupFormSubscriptions();
		this.setupReactiveStreams();
		this.loadFilterOptions();

		// Load categories on initialization
		this.loadCategoriesFromBackend();

		// Collapse filters by default on mobile for better initial fit
		if (this.isMobile) {
			this.isCollapsed$.next(true);
		}
	}

	ngOnChanges(changes: SimpleChanges): void {
		if (changes['isMobile'] && !changes['isMobile'].firstChange) {
			const mobile = changes['isMobile'].currentValue as boolean;
			// Auto-collapse when switching to mobile; keep current state when going back to desktop
			if (mobile) {
				this.isCollapsed$.next(true);
			}
		}

		// Update advanced section visibility when showAdvanced input changes
		if (changes['showAdvanced']) {
			this.updateFilterSectionVisibility();
		}

		// Update filter options when plugins change
		if (changes['plugins'] && !changes['plugins'].firstChange) {
			this.loadFilterOptions();
		}
	}

	ngOnDestroy(): void {
		// Cleanup handled by @UntilDestroy decorator
	}

	private initializeForm(): void {
		this.filterForm = this.formBuilder.group({
			search: [''],
			categories: [[]],
			status: [[]],
			types: [[]],
			tags: [[]],
			priceRange: this.formBuilder.group({
				min: [DEFAULT_PRICE_RANGE.min],
				max: [DEFAULT_PRICE_RANGE.max]
			}),
			sortBy: [PluginSortOption.DOWNLOADS],
			sortDirection: ['desc'],
			author: [''],
			license: [[]],
			minDownloads: [0],
			dateRange: this.formBuilder.group({
				from: [null],
				to: [null]
			}),
			featured: [false],
			verified: [false]
		});
	}

	private setupFilterSections(): void {
		this.filterSections = [
			{
				id: 'search',
				label: 'Search & Sort',
				icon: 'search-outline',
				expanded: true,
				visible: true
			},
			{
				id: 'categories',
				label: 'Categories',
				icon: 'grid-outline',
				expanded: true,
				visible: false // Initially hidden until categories are loaded
			},
			{
				id: 'properties',
				label: 'Properties',
				icon: 'options-outline',
				expanded: false,
				visible: true
			},
			{
				id: 'pricing',
				label: 'Pricing',
				icon: 'pricetags-outline',
				expanded: false,
				visible: true
			},
			{
				id: 'advanced',
				label: 'Advanced',
				icon: 'settings-outline',
				expanded: false,
				visible: this.showAdvanced
			}
		];
	}

	private setupComputedObservables(): void {
		this.filteredPluginsCount$ = this.filterForm.valueChanges.pipe(
			startWith(this.filterForm.value),
			map(() => this.getFilteredPluginsCount()),
			distinctUntilChanged()
		);

		this.hasActiveFilters$ = this.filterForm.valueChanges.pipe(
			startWith(this.filterForm.value),
			map(() => this.hasAnyActiveFilters()),
			distinctUntilChanged()
		);

		this.searchSuggestions$ = this.filterForm.get('search')!.valueChanges.pipe(
			startWith(''),
			debounceTime(200),
			map((searchTerm) => this.generateSearchSuggestions(searchTerm || '')),
			distinctUntilChanged()
		);
	}

	private setupFormSubscriptions(): void {
		// Main filter changes with debounce
		this.filterForm.valueChanges
			.pipe(
				debounceTime(300),
				map((formValue) => this.mapFormValueToFilter(formValue)),
				// Compared with the filter in use, not with the form's last one: `clearAllFilters` changes it in between
				filter(
					(filters) =>
						JSON.stringify(filters) !== JSON.stringify(this.reactiveFilterService.getCurrentFilter())
				),
				untilDestroyed(this)
			)
			.subscribe((filters) => this.applyFilter(filters));
	}

	/** Gives the filter state and the marketplace a filter the form shows. */
	private applyFilter(filters: IPluginFilter): void {
		this.updateActiveFiltersCount(filters);
		this.ownFilter = filters;
		this.reactiveFilterService.setFilter(filters);
		this.filterChange.emit(filters);
	}

	/**
	 * Setup reactive streams for filter state management
	 * Observer Pattern: Subscribe to filter changes
	 */
	private setupReactiveStreams(): void {
		// At once, without a delay: a filter shown late would undo what was chosen in the meantime
		this.reactiveFilterService.filterImmediate$.pipe(untilDestroyed(this)).subscribe((filter) => {
			// The form's own filter: written back, it would undo what a filter leaves out, such as a space being typed
			if (filter === this.ownFilter) {
				return;
			}
			// Update form without triggering valueChanges
			this.filterForm.patchValue(this.mapFilterToFormValue(filter), { emitEvent: false });
		});

		// Subscribe to active filter count
		this.reactiveFilterService.activeFilterCount$.pipe(untilDestroyed(this)).subscribe((count) => {
			this.activeFiltersCount$.next(count);
		});
	}

	private mapFormValueToFilter(formValue: any): IPluginFilter {
		return {
			search: formValue.search?.trim() || undefined,
			categories: formValue.categories?.length ? formValue.categories : undefined,
			status: formValue.status?.length ? formValue.status : undefined,
			types: formValue.types?.length ? formValue.types : undefined,
			tags: formValue.tags?.length ? formValue.tags : undefined,
			priceRange: this.isValidPriceRange(formValue.priceRange) ? formValue.priceRange : undefined,
			sortBy: formValue.sortBy || PluginSortOption.DOWNLOADS,
			sortDirection: formValue.sortDirection || 'desc',
			author: formValue.author?.trim() || undefined,
			license: formValue.license?.length ? formValue.license : undefined,
			minDownloads: formValue.minDownloads > 0 ? formValue.minDownloads : undefined,
			dateRange: this.isValidDateRange(formValue.dateRange) ? formValue.dateRange : undefined,
			featured: formValue.featured || undefined,
			verified: formValue.verified || undefined
		};
	}

	/** The form's value for a filter: a part the filter leaves out gets the form's default. */
	private mapFilterToFormValue(filters: IPluginFilter) {
		return {
			search: filters.search || '',
			categories: filters.categories || [],
			status: filters.status || [],
			types: filters.types || [],
			tags: filters.tags || [],
			priceRange: filters.priceRange || { ...DEFAULT_PRICE_RANGE },
			sortBy: filters.sortBy || PluginSortOption.DOWNLOADS,
			sortDirection: filters.sortDirection || 'desc',
			author: filters.author || '',
			license: filters.license || [],
			minDownloads: filters.minDownloads || 0,
			dateRange: filters.dateRange || { from: null, to: null },
			featured: filters.featured || false,
			verified: filters.verified || false
		};
	}

	private loadFilterOptions(): void {
		// The plugins are those the filters left: the options seen before stay, so that another one can still be chosen
		const options = (known: string[], values: string[]) => [...new Set([...known, ...values.filter(Boolean)])].sort();
		this.licenseOptions = options(
			this.licenseOptions,
			this.plugins.map((p) => p.license)
		);
		this.authorOptions = options(
			this.authorOptions,
			this.plugins.map((p) => p.author)
		);
	}

	/**
	 * Load plugin categories from the backend using state management
	 * Implements automatic loading on component initialization
	 */
	private loadCategoriesFromBackend(): void {
		// Set loading state
		this.isCategoriesLoading = true;

		// Dispatch action to load categories with filters
		this.actions.dispatch(PluginCategoryActions.loadAll({ isActive: true }));

		// Subscribe to loading state
		this.pluginCategoryQuery.isLoading$.pipe(untilDestroyed(this)).subscribe({
			next: (isLoading) => {
				this.isCategoriesLoading = isLoading;
			}
		});

		// Subscribe to categories from store with reactive updates
		combineLatest([this.pluginCategoryQuery.activeCategories$, this.pluginCategoryQuery.hasNext$])
			.pipe(
				tap(([categories, hasNext]) => {
					this.hasCategoriesLoaded = true;
					this.isCategoriesLoading = false;

					this.categoryOptions = categories.map((category) => ({
						value: category.id,
						label: category.name,
						icon: category.icon || 'cube-outline',
						count: 0
					}));
					this.updateCategorySectionVisibility();
				}),
				untilDestroyed(this)
			)
			.subscribe({
				error: (error) => {
					console.error('Failed to load plugin categories:', error);
					this.hasCategoriesLoaded = true;
					this.isCategoriesLoading = false;
					this.categoryOptions = [];
					this.updateCategorySectionVisibility();
				}
			});
	}

	/**
	 * Load more categories for infinite scroll
	 * Command Pattern: Dispatch loadMore action
	 */
	public loadMoreCategories(): void {
		if (!this.pluginCategoryQuery.hasNext || this.isCategoriesLoading) {
			return;
		}

		this.actions.dispatch(PluginCategoryActions.loadMore());
	}

	/**
	 * Get filtered plugins count using Strategy Pattern
	 */
	private getFilteredPluginsCount(): number {
		const filters = this.mapFormValueToFilter(this.filterForm.value);
		return this.filterStrategyService.countFiltered(this.plugins, filters);
	}

	/**
	 * Apply filters to plugins using Strategy Pattern
	 */
	private applyFiltersToPlugins(plugins: IPlugin[], filters: IPluginFilter): IPlugin[] {
		return this.filterStrategyService.applyFilters(plugins, filters);
	}

	/**
	 * Update active filters count using Strategy Service
	 */
	private updateActiveFiltersCount(filters: IPluginFilter): void {
		const count = this.filterStrategyService.countActiveFilters(filters);
		this.activeFiltersCount$.next(count);
	}

	/**
	 * Check if any filters are active using Strategy Service
	 */
	private hasAnyActiveFilters(): boolean {
		const filters = this.mapFormValueToFilter(this.filterForm.value);
		return this.filterStrategyService.hasActiveFilters(filters);
	}

	private isValidPriceRange(priceRange: any): boolean {
		return (
			priceRange &&
			typeof priceRange.min === 'number' &&
			typeof priceRange.max === 'number' &&
			priceRange.min >= 0 &&
			priceRange.max >= priceRange.min &&
			// The whole range is the form's default: no filter
			!(priceRange.min === DEFAULT_PRICE_RANGE.min && priceRange.max === DEFAULT_PRICE_RANGE.max)
		);
	}

	private isValidDateRange(dateRange: any): boolean {
		return dateRange && (dateRange.from || dateRange.to);
	}

	private generateSearchSuggestions(searchTerm: string): string[] {
		if (!searchTerm || searchTerm.length < 2) return [];

		const suggestions = new Set<string>();
		const term = searchTerm.toLowerCase();

		// Plugin names
		this.plugins.forEach((plugin) => {
			if (plugin.name?.toLowerCase().includes(term)) {
				suggestions.add(plugin.name);
			}
			if (plugin.author?.toLowerCase().includes(term)) {
				suggestions.add(plugin.author);
			}
		});

		// Category suggestions
		this.categoryOptions.forEach((category) => {
			if (category.label.toLowerCase().includes(term)) {
				suggestions.add(category.label);
			}
		});

		return Array.from(suggestions).slice(0, 5);
	}

	private updateFilterSectionVisibility(): void {
		this.filterSections.forEach((section) => {
			if (section.id === 'advanced') {
				section.visible = this.showAdvanced;
			}
		});
	}

	/**
	 * Update category section visibility based on whether categories are available
	 */
	private updateCategorySectionVisibility(): void {
		this.filterSections.forEach((section) => {
			if (section.id === 'categories') {
				section.visible = this.hasCategoriesLoaded && this.categoryOptions.length > 0;
			}
		});
	}

	// Public methods for template
	public toggleSection(sectionId: string): void {
		const section = this.filterSections.find((s) => s.id === sectionId);
		if (section) {
			section.expanded = !section.expanded;
		}
	}

	public toggleCollapse(): void {
		this.isCollapsed$.next(!this.isCollapsed$.value);
	}

	/**
	 * Clear all filters using Command Pattern
	 */
	public clearAllFilters(): void {
		this.filterForm.reset(this.mapFilterToFormValue({}));
		// The marketplace drops its filters first, so that the cleared form's filter is a change it loads
		this.clearFilters.emit();
		// At once, not after the form's delay: what is typed right after Clear must not be mixed with it
		this.applyFilter(this.mapFormValueToFilter(this.filterForm.value));
	}

	/**
	 * Select/deselect a value of a multiple-choice filter, through the form so that the change is emitted. The form
	 * gets a new array: the previous value is compared with the next one, and changing it in place hides the change.
	 */
	private toggleValue<T>(field: 'categories' | 'status' | 'types', value: T): void {
		const values: T[] = this.filterForm.get(field)?.value || [];
		this.filterForm.patchValue({
			[field]: values.includes(value) ? values.filter((item) => item !== value) : [...values, value]
		});
	}

	/**
	 * Select/deselect category
	 */
	public selectCategory(category: string): void {
		this.toggleValue('categories', category);
	}

	public isCategorySelected(category: string): boolean {
		const categories = this.filterForm.get('categories')?.value || [];
		return categories.includes(category);
	}

	public selectStatus(status: PluginStatus): void {
		this.toggleValue('status', status);
	}

	public isStatusSelected(status: PluginStatus): boolean {
		const statuses = this.filterForm.get('status')?.value || [];
		return statuses.includes(status);
	}

	public selectType(type: PluginType): void {
		this.toggleValue('types', type);
	}

	public isTypeSelected(type: PluginType): boolean {
		const types = this.filterForm.get('types')?.value || [];
		return types.includes(type);
	}

	public getStatusBadgeStatus(status: PluginStatus): string {
		return this.utils.getStatusBadgeStatus(status);
	}

	public getTypeBadgeStatus(type: PluginType): string {
		return this.utils.getPluginTypeBadgeStatus(type);
	}

	public getCategoryIcon(category: string): string {
		const option = this.categoryOptions.find((c) => c.value === category);
		return option?.icon || 'cube-outline';
	}

	public formatSortOption(option: PluginSortOption): string {
		switch (option) {
			case PluginSortOption.NAME:
				return 'Name';
			case PluginSortOption.DOWNLOADS:
				return 'Downloads';
			case PluginSortOption.UPLOAD_DATE:
				return 'Upload Date';
			case PluginSortOption.LAST_UPDATED:
				return 'Last Updated';
			case PluginSortOption.AUTHOR:
				return 'Author';
			case PluginSortOption.STATUS:
				return 'Status';
			default:
				return option;
		}
	}

	public exportFilters(): IPluginFilter {
		return this.mapFormValueToFilter(this.filterForm.value);
	}

	public importFilters(filters: IPluginFilter): void {
		this.filterForm.patchValue(this.mapFilterToFormValue(filters));
	}

	public selectPriceCategory(category: PluginPriceCategory): void {
		// Update price range based on selected category
		let priceRange = { ...DEFAULT_PRICE_RANGE };

		switch (category) {
			case PluginPriceCategory.FREE:
				priceRange = { min: 0, max: 0 };
				break;
			case PluginPriceCategory.FREEMIUM:
				priceRange = { min: 0, max: 50 };
				break;
			case PluginPriceCategory.PAID:
				priceRange = { min: 1, max: 500 };
				break;
			case PluginPriceCategory.ENTERPRISE:
				priceRange = { min: 100, max: 1000 };
				break;
		}

		this.filterForm.patchValue({ priceRange });
	}

	public trackByCount(index: number, count: number): number {
		return count;
	}

	/**
	 * Handle category list scroll for infinite loading
	 * @param event Scroll event from the category list container
	 */
	public onCategoryScroll(event: Event): void {
		const element = event.target as HTMLElement;
		const threshold = 100; // Load more when within 100px of bottom

		if (element.scrollHeight - element.scrollTop - element.clientHeight < threshold) {
			this.loadMoreCategories();
		}
	}

	/**
	 * Check if categories are being loaded
	 */
	public get isCategoriesLoadingMore(): boolean {
		return this.isCategoriesLoading && this.categoryOptions.length > 0;
	}

	/**
	 * Check if there are more categories to load
	 */
	public get hasMoreCategories(): boolean {
		return this.pluginCategoryQuery.hasNext;
	}
}
