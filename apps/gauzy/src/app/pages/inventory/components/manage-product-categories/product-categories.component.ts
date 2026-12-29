import { AfterViewInit, Component, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Cell } from 'angular2-smart-table';
import { TranslateService } from '@ngx-translate/core';
import { NbDialogService } from '@nebular/theme';
import { debounceTime, filter, tap } from 'rxjs/operators';
import { combineLatest, Subject, firstValueFrom } from 'rxjs';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import {
	ComponentLayoutStyleEnum,
	FeatureEnum,
	ID,
	IOrganization,
	IProductCategoryTranslatable,
	IProductCategoryTranslated
} from '@gauzy/contracts';
import { ProductCategoryService, ServerDataSource, Store, ToastrService } from '@gauzy/ui-core/core';
import { API_PREFIX, ComponentEnum, distinctUntilChange } from '@gauzy/ui-core/common';
import { ImageRowComponent } from '../inventory-table-components';
import {
	DeleteConfirmationComponent,
	IPaginationBase,
	PaginationFilterBaseComponent,
	ProductCategoryMutationComponent
} from '@gauzy/ui-core/shared';
import { CategoryFormDialogComponent } from './category-form-dialog/category-form-dialog.component';
import { categoryName, ICategoryRow } from './category-form-dialog/category-parents';

/** Off by default. A plugin declares it, so the enum of the core features does not name it. */
const ITEM_MASTER_FEATURE = 'FEATURE_ITEM_MASTER' as unknown as FeatureEnum;

@UntilDestroy({ checkProperties: true })
@Component({
    selector: 'ngx-product-categories',
    templateUrl: './product-categories.component.html',
    styleUrls: ['./product-categories.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class ProductCategoriesComponent extends PaginationFilterBaseComponent implements AfterViewInit, OnInit {
	smartTableSource: ServerDataSource;
	settingsSmartTable: object;
	loading: boolean = false;
	disableButton: boolean = true;
	selectedProductCategory: IProductCategoryTranslated;
	productCategories: IProductCategoryTranslated[] = [];
	selectedOrganization: IOrganization;
	viewComponentName: ComponentEnum;
	dataLayoutStyle = ComponentLayoutStyleEnum.TABLE;
	componentLayoutStyleEnum = ComponentLayoutStyleEnum;

	public organization: IOrganization;
	categories$: Subject<any> = this.subject$;
	private _refresh$: Subject<any> = new Subject();
	/** Whether the table shows the place of each category in the tree. */
	private showsTree = false;
	private categoryNames: ReadonlyMap<ID, string> = new Map();

	constructor(
		public readonly translateService: TranslateService,
		private readonly dialogService: NbDialogService,
		private readonly productCategoryService: ProductCategoryService,
		private readonly toastrService: ToastrService,
		private readonly store: Store,
		private readonly http: HttpClient
	) {
		super(translateService);
		this.setView();
	}

	ngOnInit() {
		this._loadSmartTableSettings();
		this._applyTranslationOnSmartTable();
		this.categories$
			.pipe(
				debounceTime(100),
				tap(() => this.clearItem()),
				tap(() => this.getTranslatedProductCategories()),
				untilDestroyed(this)
			)
			.subscribe();
		this.pagination$
			.pipe(
				debounceTime(100),
				distinctUntilChange(),
				tap(() => this.categories$.next(true)),
				untilDestroyed(this)
			)
			.subscribe();
	}

	ngAfterViewInit() {
		const storeOrganization$ = this.store.selectedOrganization$;
		const preferredLanguage$ = this.store.preferredLanguage$;
		combineLatest([storeOrganization$, preferredLanguage$])
			.pipe(
				debounceTime(300),
				filter(([organization, language]) => !!organization && !!language),
				tap(([organization]) => (this.organization = organization)),
				distinctUntilChange(),
				tap(() => this._refresh$.next(true)),
				tap(() => this.categories$.next(true)),
				untilDestroyed(this)
			)
			.subscribe();
		this._refresh$
			.pipe(
				filter(() => this.dataLayoutStyle === ComponentLayoutStyleEnum.CARDS_GRID),
				tap(() => this.refreshPagination()),
				tap(() => (this.productCategories = [])),
				untilDestroyed(this)
			)
			.subscribe();
	}

	setView() {
		this.viewComponentName = ComponentEnum.PRODUCT_CATEGORY;
		this.store
			.componentLayout$(this.viewComponentName)
			.pipe(
				distinctUntilChange(),
				tap((componentLayout) => (this.dataLayoutStyle = componentLayout)),
				tap(() => this.refreshPagination()),
				filter((componentLayout) => componentLayout === ComponentLayoutStyleEnum.CARDS_GRID),
				tap(() => (this.productCategories = [])),
				tap(() => this.categories$.next(true)),
				untilDestroyed(this)
			)
			.subscribe();
	}

	async _loadSmartTableSettings() {
		const pagination: IPaginationBase = this.getPagination();
		this.settingsSmartTable = {
			actions: false,
			editable: true,
			selectedRowIndex: -1,
			noDataMessage: this.getTranslation('SM_TABLE.NO_DATA.PRODUCT_CATEGORY'),
			pager: {
				display: false,
				perPage: pagination ? pagination.itemsPerPage : 10
			},
			columns: {
				imageUrl: {
					title: this.getTranslation('INVENTORY_PAGE.IMAGE'),
					width: '10%',
					isFilterable: false,
					type: 'custom',
					renderComponent: ImageRowComponent,
					componentInitFunction: (instance: ImageRowComponent, cell: Cell) => {
						instance.rowData = cell.getRow().getData();
						instance.value = cell.getValue();
					}
				},
				name: {
					title: this.getTranslation('INVENTORY_PAGE.NAME'),
					type: 'string',
					width: '40%'
				},
				description: {
					title: this.getTranslation('INVENTORY_PAGE.DESCRIPTION'),
					type: 'string',
					isFilterable: false
				},
				...(this.showsTree ? this.treeColumns() : {})
			}
		};
	}

	/** Under which category each one stands, and at which place there. */
	private treeColumns(): object {
		return {
			parentName: {
				title: this.getTranslation('INVENTORY_PAGE.PARENT_CATEGORY'),
				type: 'string',
				isFilterable: false,
				isSortable: false
			},
			sortOrder: {
				title: this.getTranslation('INVENTORY_PAGE.CATEGORY_ORDER'),
				type: 'string',
				width: '10%',
				isFilterable: false
			}
		};
	}

	/** With the item master on, a category also gets a place in the tree, and texts per language that stay typed. */
	private get hasItemMaster(): boolean {
		return this.store.hasFeatureEnabled(ITEM_MASTER_FEATURE);
	}

	private _applyTranslationOnSmartTable() {
		this.translateService.onLangChange
			.pipe(
				tap(() => this._loadSmartTableSettings()),
				untilDestroyed(this)
			)
			.subscribe();
	}

	async onAdd() {
		if (!this.organization) {
			return;
		}
		if (this.hasItemMaster) {
			return this.openForm(null);
		}
		try {
			const dialog = this.dialogService.open(ProductCategoryMutationComponent);
			const productCategory = await firstValueFrom(dialog.onClose);

			if (productCategory) {
				this.toastrService.success('INVENTORY_PAGE.PRODUCT_CATEGORY_SAVED', {
					name: productCategory.name
				});
				this._refresh$.next(true);
				this.categories$.next(true);
			}
		} catch (error) {
			console.log('Error while creating product categories', error);
		}
	}

	async onEdit(selectedItem?: IProductCategoryTranslated) {
		if (selectedItem) {
			this.selectProductCategory({
				isSelected: true,
				data: selectedItem
			});
		}
		if (!this.organization) {
			return;
		}

		try {
			const editProductCategory = this.selectedProductCategory
				? await this.productCategoryService.getById(this.selectedProductCategory.id)
				: null;

			if (this.hasItemMaster) {
				return await this.openForm(editProductCategory);
			}

			const dialog = this.dialogService.open(ProductCategoryMutationComponent, {
				context: {
					productCategory: editProductCategory
				}
			});
			const productCategory = await firstValueFrom(dialog.onClose);

			if (productCategory) {
				let productCategoryTranslation = productCategory.translations[0];
				this.toastrService.success('INVENTORY_PAGE.PRODUCT_CATEGORY_SAVED', {
					name: productCategoryTranslation?.name
				});
				this._refresh$.next(true);
				this.categories$.next(true);
			}
		} catch (error) {
			console.log('Error while updating product categories', error);
		}
	}

	private async openForm(category: IProductCategoryTranslatable | null): Promise<void> {
		const dialog = this.dialogService.open(CategoryFormDialogComponent, {
			context: { category },
			// A click beside the dialog does not close it, so what was typed is not lost. It answers Escape itself.
			closeOnBackdropClick: false,
			closeOnEsc: false
		});
		const name = await firstValueFrom(dialog.onClose);
		if (name) {
			this.toastrService.success('INVENTORY_PAGE.PRODUCT_CATEGORY_SAVED', { name });
			this._refresh$.next(true);
			this.categories$.next(true);
		}
	}

	async delete(selectedItem?: IProductCategoryTranslated) {
		if (selectedItem) {
			this.selectProductCategory({
				isSelected: true,
				data: selectedItem
			});
		}
		const result = await firstValueFrom(this.dialogService.open(DeleteConfirmationComponent).onClose);

		if (result) {
			if (this.selectedProductCategory) {
				const { id, name } = this.selectedProductCategory;
				await this.productCategoryService
					.delete(id)
					.then(() => {
						this.toastrService.success('INVENTORY_PAGE.PRODUCT_CATEGORY_DELETED', {
							name
						});
					})
					.finally(() => {
						this._refresh$.next(true);
						this.categories$.next(true);
					});
			}
		}
	}

	selectProductCategory({ isSelected, data }) {
		this.disableButton = !isSelected;
		this.selectedProductCategory = isSelected ? data : null;
	}

	/**
	 * Register Smart Table Source Config
	 */
	setSmartTableSource() {
		if (!this.organization) {
			return;
		}
		try {
			this.loading = true;

			const { tenantId } = this.store.user;
			const { id: organizationId } = this.organization;

			this.smartTableSource = new ServerDataSource(this.http, {
				endPoint: `${API_PREFIX}/product-categories/pagination`,
				relations: ['translations'],
				where: {
					...{ organizationId, tenantId },
					...this.filters.where
				},
				resultMap: (item: ICategoryRow) => {
					return Object.assign({}, item, this.showsTree ? { parentName: this.parentNameOf(item) } : {});
				},
				finalize: () => {
					if (this.dataLayoutStyle === ComponentLayoutStyleEnum.CARDS_GRID) {
						this.productCategories.push(...this.smartTableSource.getData());
					}
					this.setPagination({
						...this.getPagination(),
						totalItems: this.smartTableSource.count()
					});
					this.loading = false;
				}
			});
		} catch (error) {
			this.loading = false;
			this.toastrService.danger(error);
		}
	}

	/**
	 * GET product categories smart table source
	 */
	private async getTranslatedProductCategories() {
		if (!this.organization) {
			return;
		}
		try {
			if (this.hasItemMaster || this.showsTree) {
				await this.readTree();
			}
			this.setSmartTableSource();
			const { activePage, itemsPerPage } = this.getPagination();
			this.smartTableSource.setPaging(activePage, itemsPerPage, false);

			if (this.dataLayoutStyle === ComponentLayoutStyleEnum.CARDS_GRID) {
				await this.smartTableSource.getElements();
			}
		} catch (error) {
			this.toastrService.danger(error);
		}
	}

	/** Reads what the columns of the tree show, and adds or takes them out when the feature was turned on or off. */
	private async readTree(): Promise<void> {
		if (this.showsTree !== this.hasItemMaster) {
			this.showsTree = this.hasItemMaster;
			await this._loadSmartTableSettings();
		}
		if (!this.showsTree) {
			return;
		}
		const { tenantId } = this.store.user;
		const { id: organizationId } = this.organization;
		// The names of the organization before are not for this one, and the table is shown without them too. Each read
		// fills its own map, so one that ends late does not replace the names of a newer one.
		const names = new Map<ID, string>();
		this.categoryNames = names;
		try {
			const { items } = await firstValueFrom(
				this.productCategoryService.getAllTranslated({ organizationId, tenantId })
			);
			items.forEach((category) => names.set(category.id, categoryName(category)));
		} catch (error) {
			this.toastrService.danger(error);
		}
	}

	private parentNameOf({ parentId }: ICategoryRow): string {
		return (parentId && this.categoryNames.get(parentId)) || '';
	}

	/*
	 * Clear selected item
	 */
	clearItem() {
		this.selectProductCategory({
			isSelected: false,
			data: null
		});
	}

	ngOnDestroy() {}
}
