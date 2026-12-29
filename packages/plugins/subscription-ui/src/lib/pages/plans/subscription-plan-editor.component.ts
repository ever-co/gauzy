import {
	ChangeDetectionStrategy,
	Component,
	computed,
	DestroyRef,
	effect,
	ElementRef,
	inject,
	signal,
	untracked
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { NbButtonModule, NbCheckboxModule, NbInputModule, NbSelectModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { map } from 'rxjs';
import { ID } from '@gauzy/contracts';
import { currencyDecimals } from '../../common/decimal';
import { pageRead } from '../../common/page-read';
import { draftOf, IPlanDraft, newPlan, planChanges, PlanField, planOf } from '../../common/plan-draft';
import { SubscriptionInactiveDirective } from '../../components/shared/subscription-inactive.directive';
import { SubscriptionNoticeComponent } from '../../components/shared/subscription-notice.component';
import { SubscriptionPickerComponent } from '../../components/shared/subscription-picker.component';
import { SubscriptionProblemComponent } from '../../components/shared/subscription-problem.component';
import { SubscriptionSelectLabelDirective } from '../../components/shared/subscription-select-label.directive';
import { BILLING_PERIODS, IChoice, ISubscriptionPlan } from '../../models/subscription.model';
import { SubscriptionAccessService } from '../../services/subscription-access.service';
import { SubscriptionLookupService } from '../../services/subscription-lookup.service';
import { SubscriptionsApiService } from '../../services/subscriptions-api.service';
import {
	PLAN_CODE_MAX_LENGTH,
	PLAN_DESCRIPTION_MAX_LENGTH,
	PLAN_NAME_MAX_LENGTH,
	PLANS_LINK
} from '../../subscription-ui.constants';

/** Makes a plan, or changes the one its address names. Every field of the plan that the API takes is here. */
@Component({
	selector: 'ngx-subscription-plan-editor',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		FormsModule,
		NbButtonModule,
		NbCheckboxModule,
		NbInputModule,
		NbSelectModule,
		RouterLink,
		SubscriptionInactiveDirective,
		SubscriptionNoticeComponent,
		SubscriptionPickerComponent,
		SubscriptionProblemComponent,
		SubscriptionSelectLabelDirective,
		TranslatePipe
	],
	templateUrl: './subscription-plan-editor.component.html',
	styleUrl: '../../styles/subscriptions.scss'
})
export class SubscriptionPlanEditorComponent {
	private readonly access = inject(SubscriptionAccessService);
	private readonly api = inject(SubscriptionsApiService);
	private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
	private readonly lookup = inject(SubscriptionLookupService);
	private readonly router = inject(Router);

	protected readonly home = PLANS_LINK;
	protected readonly periods = BILLING_PERIODS;
	protected readonly nameMaxLength = PLAN_NAME_MAX_LENGTH;
	protected readonly codeMaxLength = PLAN_CODE_MAX_LENGTH;
	protected readonly descriptionMaxLength = PLAN_DESCRIPTION_MAX_LENGTH;

	/** The plan that is changed; nothing while a new one is made. */
	protected readonly id = toSignal(inject(ActivatedRoute).paramMap.pipe(map((params) => params.get('id'))));
	protected readonly read = pageRead<ISubscriptionPlan>();
	protected readonly draft = signal<IPlanDraft | null>(null);

	private readonly currencyRead = pageRead<IChoice[]>();
	private readonly targetRead = pageRead<IChoice[]>();
	private readonly targetNameRead = pageRead<string | null>();
	protected readonly currencies = computed(() => this.currencyRead.answer() ?? []);
	protected readonly targets = computed(() => this.targetRead.answer() ?? []);
	/** What the plan sells, before the list of everything it may sell has come that far. */
	protected readonly targetName = computed(() => this.targetNameRead.answer() ?? '');
	protected readonly mayReadProducts = computed(() => this.lookup.mayReadProducts());

	protected readonly tried = signal(false);
	protected readonly saving = signal(false);
	protected readonly problem = signal<unknown>(null);
	private readonly wrong = computed(() => {
		const draft = this.draft();
		return new Set(this.tried() && draft ? planOf(draft).wrong : []);
	});
	protected readonly decimals = computed(() => currencyDecimals(this.draft()?.currency ?? 'USD'));

	/** Counts what the page was opened for: the answer to a save belongs to what was open when it was sent. */
	private opened = 0;

	constructor() {
		inject(DestroyRef).onDestroy(() => this.opened++);
		effect(() => {
			const id = this.id();
			if (!this.access.organizationId()) return;
			untracked(() => this.open(id ?? null));
		});
	}

	protected load(id = this.id()): void {
		this.read.start(this.api.plan(id as ID), (plan) => {
			this.draft.set(draftOf(plan));
			this.targetNameRead.start(this.lookup.target(plan));
		});
	}

	protected type<K extends keyof IPlanDraft>(field: K, value: IPlanDraft[K]): void {
		this.draft.update((draft) => (draft ? { ...draft, [field]: value } : draft));
	}

	protected isWrong(field: PlanField): boolean {
		return this.wrong().has(field);
	}

	protected save(): void {
		const draft = this.draft();
		if (!draft || this.saving()) return;
		this.tried.set(true);
		const { body, wrong } = planOf(draft);
		if (wrong.length) {
			this.host.nativeElement.querySelector<HTMLElement>(`#plan-${wrong[0]}`)?.focus();
			return;
		}
		this.saving.set(true);
		this.problem.set(null);
		const read = this.read.answer();
		const opened = this.opened;
		(read ? this.api.updatePlan(read.id, planChanges(read, body)) : this.api.createPlan(body)).subscribe({
			next: () => {
				if (opened === this.opened) void this.router.navigateByUrl(PLANS_LINK);
			},
			error: (error: unknown) => {
				if (opened !== this.opened) return;
				this.saving.set(false);
				this.problem.set(error);
			}
		});
	}

	private open(id: ID | null): void {
		this.opened++;
		this.saving.set(false);
		[this.read, this.targetRead, this.targetNameRead].forEach((one) => one.clear());
		this.draft.set(null);
		this.tried.set(false);
		this.problem.set(null);
		this.currencyRead.start(this.lookup.currencies());
		this.targetRead.start(this.lookup.targets());
		if (id) this.load(id);
		else this.draft.set(newPlan(this.access.currency()));
	}
}
