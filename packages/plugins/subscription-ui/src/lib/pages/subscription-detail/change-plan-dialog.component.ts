import { ChangeDetectionStrategy, Component, computed, inject, Input, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NbButtonModule, NbCardModule, NbDialogRef, NbInputModule, NbRadioModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { typeable, typedQuantity } from '../../common/decimal';
import { pageRead } from '../../common/page-read';
import { RetryKey } from '../../common/retry-key';
import { SubscriptionInactiveDirective } from '../../components/shared/subscription-inactive.directive';
import { SubscriptionNoticeComponent } from '../../components/shared/subscription-notice.component';
import { SubscriptionPickerComponent } from '../../components/shared/subscription-picker.component';
import { SubscriptionProblemComponent } from '../../components/shared/subscription-problem.component';
import {
	IPlanChangeOutcome,
	ISubscription,
	ISubscriptionPlan,
	PLAN_CHANGE_TIMES,
	PlanChangeTime
} from '../../models/subscription.model';
import { SubscriptionFormatService } from '../../services/subscription-format.service';
import { SubscriptionsApiService } from '../../services/subscriptions-api.service';
import { NOTE_MAX_LENGTH } from '../../subscription-ui.constants';

/**
 * Moves a subscription to another plan in the same currency: now, with the difference for the rest of the period
 * settled, or when the next period begins.
 */
@Component({
	selector: 'ngx-change-plan-dialog',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		FormsModule,
		NbButtonModule,
		NbCardModule,
		NbInputModule,
		NbRadioModule,
		SubscriptionInactiveDirective,
		SubscriptionNoticeComponent,
		SubscriptionPickerComponent,
		SubscriptionProblemComponent,
		TranslatePipe
	],
	// The dialog of the app would close on Escape also while the answer is awaited.
	host: { '(document:keyup.escape)': 'cancel()' },
	templateUrl: './change-plan-dialog.component.html',
	styleUrl: '../../components/shared/subscription-dialog.scss'
})
export class ChangePlanDialogComponent implements OnInit {
	private readonly api = inject(SubscriptionsApiService);
	private readonly format = inject(SubscriptionFormatService);
	private readonly ref = inject(NbDialogRef) as NbDialogRef<ChangePlanDialogComponent>;

	/** The subscription as the page behind the dialog shows it. */
	@Input() record!: () => ISubscription;
	@Input() done!: (outcome: IPlanChangeOutcome) => void;
	@Input() refused!: () => void;

	protected readonly times = PLAN_CHANGE_TIMES;
	protected readonly noteMaxLength = NOTE_MAX_LENGTH;
	protected readonly plans = pageRead<ISubscriptionPlan[]>();
	/**
	 * The plans in the order a person looks for them, each with how often it bills. The chosen one stays also when the
	 * subscription is on it by now: the change may have been made although its answer was lost.
	 */
	protected readonly choices = computed(() =>
		(this.plans.answer() ?? [])
			.filter((plan) => plan.id !== this.record().planId || plan.id === this.planId())
			.map((plan) => ({ value: plan.id, label: `${plan.name} (${this.format.cadence(plan)})` }))
	);

	protected readonly planId = signal<string | null>(null);
	protected readonly effective = signal<PlanChangeTime>('IMMEDIATE');
	protected readonly quantity = signal('');
	protected readonly note = signal('');
	protected readonly tried = signal(false);
	protected readonly saving = signal(false);
	protected readonly problem = signal<unknown>(null);
	private readonly exactQuantity = computed(() => typedQuantity(this.quantity()));
	protected readonly planMissing = computed(() => this.tried() && !this.planId());
	protected readonly quantityWrong = computed(() => this.tried() && !this.exactQuantity());
	private readonly key = new RetryKey();
	/** The quantity the dialog opened with. The record behind it is read again after every refusal. */
	private quantityShown = '';

	ngOnInit(): void {
		this.quantityShown = typeable(this.record().quantity);
		this.quantity.set(this.quantityShown);
		this.readPlans();
	}

	protected readPlans(): void {
		this.plans.start(this.api.allPlans({ isActive: true, currency: this.record().currency }));
	}

	protected confirm(): void {
		if (this.saving()) return;
		this.tried.set(true);
		const [planId, quantity] = [this.planId(), this.exactQuantity()];
		if (!planId || !quantity) return;
		this.saving.set(true);
		this.problem.set(null);
		const body = {
			planId,
			effective: this.effective(),
			note: this.note().trim(),
			// A quantity that is named goes on every line, so it is named only when somebody changed it.
			...(quantity === this.quantityShown ? {} : { quantity })
		};
		this.api.changePlan(this.record(), body, this.key.for(body)).subscribe({
			next: (outcome) => {
				this.done(outcome);
				this.ref.close();
			},
			error: (error: unknown) => {
				this.key.failed(error);
				this.saving.set(false);
				this.problem.set(error);
				this.refused();
			}
		});
	}

	/** Not before the change is answered: the key that makes it safe to repeat goes with the dialog. */
	protected cancel(): void {
		if (!this.saving()) this.ref.close();
	}
}
