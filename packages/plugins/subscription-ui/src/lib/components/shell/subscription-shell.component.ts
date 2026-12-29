import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { NbCardModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { combineLatest, debounceTime, map } from 'rxjs';
import { Store } from '@gauzy/ui-core/core';
import { SubscriptionAccessService } from '../../services/subscription-access.service';
import { SUBSCRIPTION_FEATURE, SUBSCRIPTIONS_FALLBACK_LINK, SUBSCRIPTIONS_LINK } from '../../subscription-ui.constants';
import { SUBSCRIPTION_SECTIONS } from '../../subscription-ui.sections';

/**
 * Sales → Subscriptions: the title and the menu of the desk, which names only the pages the person may open.
 *
 * The desk is shown only while the selected organization has the feature: the switches of an organization arrive after
 * the first page of a visit was let in (`featureGuard`), and another organization can be selected while a page is open.
 */
@Component({
	selector: 'ngx-subscription-shell',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbCardModule, RouterLink, RouterLinkActive, RouterOutlet, TranslatePipe],
	template: `
		@if (enabled()) {
			<nb-card class="card-scroll">
				<nb-card-header>
					<h4 class="title">
						<span class="menu-setting">{{ 'MENU.SALES' | translate }}/ </span
						>{{ 'SUBSCRIPTIONS.TITLE' | translate }}
					</h4>
					<nav class="sections" data-test="sections" [attr.aria-label]="'SUBSCRIPTIONS.TITLE' | translate">
						@for (section of sections(); track section.key) {
							<a
								[routerLink]="section.path ? [home, section.path] : [home]"
								routerLinkActive="active"
								ariaCurrentWhenActive="page"
								[routerLinkActiveOptions]="{ exact: !section.path }"
								[attr.data-test]="'section-' + section.key"
								>{{ section.titleKey | translate }}</a
							>
						}
					</nav>
				</nb-card-header>
				<nb-card-body>
					<router-outlet></router-outlet>
				</nb-card-body>
			</nb-card>
		}
	`,
	styleUrl: './subscription-shell.component.scss'
})
export class SubscriptionShellComponent {
	private readonly access = inject(SubscriptionAccessService);
	private readonly store = inject(Store);
	private readonly router = inject(Router);

	protected readonly home = SUBSCRIPTIONS_LINK;
	protected readonly enabled = signal(false);
	protected readonly sections = computed(() =>
		SUBSCRIPTION_SECTIONS.filter((section) => !section.billing || this.access.mayBill())
	);

	constructor() {
		combineLatest([this.store.selectedOrganization$, this.store.featureOrganizations$, this.store.featureTenant$])
			.pipe(
				// The organization and its switches are two writes to the store: decide once both have landed.
				debounceTime(0),
				// Before an organization is selected there is nothing to decide, and nothing to show.
				map(([organization]) => (organization ? this.store.hasFeatureEnabled(SUBSCRIPTION_FEATURE) : null)),
				takeUntilDestroyed()
			)
			.subscribe((enabled) => {
				this.enabled.set(!!enabled);
				if (enabled === false) void this.router.navigateByUrl(SUBSCRIPTIONS_FALLBACK_LINK);
			});
	}
}
