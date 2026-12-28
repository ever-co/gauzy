import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { NbCardModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { PermissionsEnum } from '@gauzy/contracts';
import {
	CATALOG_COLLECTIONS_PATH,
	CATALOG_ITEMS_PATH,
	CATALOG_LINK,
	CATALOG_UNITS_PATH
} from '../../catalog-ui.constants';
import { CatalogContextService } from '../../services/catalog-context.service';

/**
 * The catalog: its title and the menu of its pages, with the open page under them. The menu names only the pages the
 * person may open; without a single organization chosen it says so instead of a page.
 */
@Component({
	selector: 'ngx-catalog-shell',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbCardModule, RouterLink, RouterLinkActive, RouterOutlet, TranslatePipe],
	template: `
		<nb-card class="card-scroll">
			<nb-card-header>
				<h4 class="title">
					<span class="menu-setting">{{ 'MENU.INVENTORY' | translate }}/ </span
					>{{ 'CATALOG.TITLE' | translate }}
				</h4>
				<nav class="sections" data-test="sections" [attr.aria-label]="'CATALOG.TITLE' | translate">
					@for (page of pages(); track page.path) {
						<a
							[routerLink]="[home, page.path]"
							routerLinkActive="active"
							ariaCurrentWhenActive="page"
							[attr.data-test]="'section-' + page.path"
							>{{ page.titleKey | translate }}</a
						>
					}
				</nav>
			</nb-card-header>
			<nb-card-body>
				@if (context.organizationId()) {
					<router-outlet></router-outlet>
				} @else {
					<p class="no-organization" data-test="no-organization">
						{{ 'CATALOG.NOTICE.ORGANIZATION' | translate }}
					</p>
				}
			</nb-card-body>
		</nb-card>
	`,
	styleUrl: './catalog-shell.component.scss'
})
export class CatalogShellComponent {
	protected readonly context = inject(CatalogContextService);
	private readonly mayViewItems = this.context.may(PermissionsEnum.PRODUCTS_VIEW);
	private readonly mayViewCollections = this.context.may(PermissionsEnum.COLLECTIONS_VIEW);
	private readonly mayViewUnits = this.context.may(PermissionsEnum.UNITS_VIEW);

	protected readonly home = CATALOG_LINK;
	protected readonly pages = computed(() => [
		...(this.mayViewItems() ? [{ path: CATALOG_ITEMS_PATH, titleKey: 'CATALOG.ITEMS.TITLE' }] : []),
		...(this.mayViewCollections()
			? [{ path: CATALOG_COLLECTIONS_PATH, titleKey: 'CATALOG.COLLECTIONS.TITLE' }]
			: []),
		...(this.mayViewUnits() ? [{ path: CATALOG_UNITS_PATH, titleKey: 'CATALOG.UNITS.TITLE' }] : [])
	]);
}
