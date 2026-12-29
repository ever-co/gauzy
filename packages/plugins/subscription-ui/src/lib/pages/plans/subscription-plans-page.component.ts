import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { NbButtonModule, NbSelectModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { PermissionsEnum } from '@gauzy/contracts';
import { pagedList } from '../../common/paged-list';
import { SubscriptionNoticeComponent } from '../../components/shared/subscription-notice.component';
import { SubscriptionPagerComponent } from '../../components/shared/subscription-pager.component';
import { SubscriptionSelectLabelDirective } from '../../components/shared/subscription-select-label.directive';
import { ISubscriptionPlan } from '../../models/subscription.model';
import { SubscriptionAccessService } from '../../services/subscription-access.service';
import { SubscriptionFormatService } from '../../services/subscription-format.service';
import { SubscriptionsApiService } from '../../services/subscriptions-api.service';
import { PLANS_LINK } from '../../subscription-ui.constants';

/** The plans, by whether they are offered to new customers. */
export const PLAN_FILTERS = ['ANY', 'OFFERED', 'NOT_OFFERED'] as const;
type PlanFilter = (typeof PLAN_FILTERS)[number];

/** Sales → Subscriptions → Plans: what customers can subscribe to, by name. */
@Component({
	selector: 'ngx-subscription-plans-page',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		NbButtonModule,
		NbSelectModule,
		RouterLink,
		SubscriptionNoticeComponent,
		SubscriptionPagerComponent,
		SubscriptionSelectLabelDirective,
		TranslatePipe
	],
	templateUrl: './subscription-plans-page.component.html',
	styleUrl: '../../styles/subscriptions.scss'
})
export class SubscriptionPlansPageComponent {
	private readonly access = inject(SubscriptionAccessService);
	private readonly api = inject(SubscriptionsApiService);
	protected readonly format = inject(SubscriptionFormatService);

	protected readonly home = PLANS_LINK;
	protected readonly filters = PLAN_FILTERS;
	protected readonly mayCreate = computed(() => this.access.holds(PermissionsEnum.SUBSCRIPTIONS_CREATE));
	protected readonly mayEdit = computed(() => this.access.holds(PermissionsEnum.SUBSCRIPTIONS_EDIT));

	protected readonly offered = signal<PlanFilter>('ANY');
	protected readonly list = pagedList<ISubscriptionPlan>((page) =>
		this.api.plans({ ...page, ...(this.offered() === 'ANY' ? {} : { isActive: this.offered() === 'OFFERED' }) })
	);

	protected narrow(offered: PlanFilter): void {
		this.offered.set(offered);
		this.list.restart();
	}
}
