import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterOutlet } from '@angular/router';
import { combineLatest, timer } from 'rxjs';
import { filter, map, switchMap } from 'rxjs/operators';
import { Store } from '@gauzy/ui-core/core';
import { areSwitchesRead } from '../guards/purchasing-feature.guard';
import { PURCHASING_FALLBACK_LINK, PURCHASING_FEATURE } from '../purchasing-ui.constants';

/** How long the feature switches may take to arrive before a feature that no list names counts as off. */
const SWITCHES_WAIT_MS = 10_000;

/**
 * Holds the purchasing pages, and shows them only while the selected organization has the feature: the switches of an
 * organization arrive after the first page of a visit was let in (`purchasingFeatureGuard`), and another organization
 * can be selected while a page is open.
 */
@Component({
	selector: 'ngx-purchasing-shell',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [RouterOutlet],
	template: `
		@if (enabled()) {
			<router-outlet></router-outlet>
		}
	`
})
export class PurchasingShellComponent {
	private readonly store = inject(Store);
	private readonly router = inject(Router);

	readonly enabled = signal(false);

	constructor() {
		combineLatest([this.store.selectedOrganization$, this.store.featureOrganizations$, this.store.featureTenant$])
			.pipe(
				filter(([organization]) => !!organization),
				// The organization and its switches are two writes to the store: decide once both have landed.
				switchMap(() => timer(areSwitchesRead(this.store) ? 0 : SWITCHES_WAIT_MS)),
				map(() => this.store.hasFeatureEnabled(PURCHASING_FEATURE)),
				takeUntilDestroyed()
			)
			.subscribe((enabled) => {
				this.enabled.set(enabled);
				if (!enabled) {
					void this.router.navigateByUrl(PURCHASING_FALLBACK_LINK);
				}
			});
	}
}
