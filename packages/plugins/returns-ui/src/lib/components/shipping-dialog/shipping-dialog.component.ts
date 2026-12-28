import { ChangeDetectionStrategy, Component, inject, Input, OnInit, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { NbButtonModule, NbCardModule, NbDialogRef, NbInputModule, NbSelectModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { Observable } from 'rxjs';
import { ID } from '@gauzy/contracts';
import { Attempt } from '../../common/attempt';
import { INamedOption, IOrderReturn, IReturnShipment, IShipReturnBody } from '../../models/returns.model';
import { REASON_MAX_LENGTH } from '../../returns-ui.constants';
import { ReturnsLookupService } from '../../services/returns-lookup.service';
import { ReturnsInactiveDirective } from '../shared/returns-inactive.directive';
import { ReturnsProblemComponent } from '../shared/returns-problem.component';

/**
 * Creates the shipment that brings the goods back. Everything in it may be left as it is: the return may already name
 * its shipping option and its place, and a carrier gives its own tracking number.
 */
@Component({
	selector: 'ngx-shipping-dialog',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		FormsModule,
		NbButtonModule,
		NbCardModule,
		NbInputModule,
		NbSelectModule,
		ReturnsInactiveDirective,
		ReturnsProblemComponent,
		TranslatePipe
	],
	template: `
		<form (ngSubmit)="confirm()">
			<nb-card
				class="dialog"
				role="dialog"
				aria-modal="true"
				aria-labelledby="returns-shipping-title"
				data-test="shipping-dialog"
			>
				<nb-card-header>
					<h5 id="returns-shipping-title">
						{{ 'RETURNS.ACTIONS.SHIPPING.TITLE' | translate: { number: record.number } }}
					</h5>
				</nb-card-header>
				<nb-card-body>
					<p>{{ 'RETURNS.DETAIL.SHIPPING.MESSAGE' | translate }}</p>
					@if (shippingOptions().length) {
						<div class="field">
							<label id="returns-shipping-option">{{ 'RETURNS.SHIPPING.OPTION' | translate }}</label>
							<nb-select
								fullWidth
								size="small"
								data-test="shipping-option"
								aria-labelledby="returns-shipping-option"
								[placeholder]="'RETURNS.SHIPPING.CHOOSE_OPTION' | translate"
								[disabled]="attempt.fixed()"
								[selected]="shippingOptionId()"
								(selectedChange)="shippingOptionId.set($event)"
							>
								@for (option of shippingOptions(); track option.id) {
									<nb-option [value]="option.id">{{ option.name }}</nb-option>
								}
							</nb-select>
						</div>
					}
					@if (warehouses().length) {
						<div class="field">
							<label id="returns-shipping-place">{{ 'RETURNS.SHIPPING.TO' | translate }}</label>
							<nb-select
								fullWidth
								size="small"
								data-test="warehouse"
								aria-labelledby="returns-shipping-place"
								[placeholder]="'RETURNS.RECEIVE.CHOOSE_LOCATION' | translate"
								[disabled]="attempt.fixed()"
								[selected]="warehouseId()"
								(selectedChange)="warehouseId.set($event)"
							>
								@for (warehouse of warehouses(); track warehouse.id) {
									<nb-option [value]="warehouse.id">{{ warehouse.name }}</nb-option>
								}
							</nb-select>
						</div>
					}
					<div class="field">
						<label for="returns-shipping-tracking">{{ 'RETURNS.SHIPPING.TRACKING' | translate }}</label>
						<input
							nbInput
							fullWidth
							fieldSize="small"
							id="returns-shipping-tracking"
							name="trackingNumber"
							autocomplete="off"
							data-test="tracking"
							[maxlength]="trackingMaxLength"
							[readOnly]="attempt.fixed()"
							[ngModel]="trackingNumber()"
							(ngModelChange)="trackingNumber.set($event)"
						/>
					</div>
					<ngx-returns-problem
						[error]="attempt.problem()"
						[hintKey]="attempt.hintKey()"
					></ngx-returns-problem>
				</nb-card-body>
				<nb-card-footer class="dialog-actions">
					<button nbButton size="small" status="basic" type="button" data-test="cancel" (click)="cancel()">
						{{ 'RETURNS.DIALOG.BACK' | translate }}
					</button>
					<button
						nbButton
						size="small"
						status="primary"
						type="submit"
						data-test="confirm"
						[ngxReturnsInactive]="attempt.inactive()"
					>
						{{
							(attempt.saving() ? 'RETURNS.DIALOG.WORKING' : 'RETURNS.ACTIONS.SHIPPING.BUTTON')
								| translate
						}}
					</button>
				</nb-card-footer>
			</nb-card>
		</form>
	`,
	styleUrl: '../shared/returns-dialog.scss'
})
export class ShippingDialogComponent implements OnInit {
	private readonly ref = inject(NbDialogRef) as NbDialogRef<ShippingDialogComponent>;
	private readonly lookup = inject(ReturnsLookupService);

	@Input() record!: Pick<IOrderReturn, 'number' | 'shippingOptionId' | 'warehouseId'>;
	@Input() submit!: (body: IShipReturnBody) => Observable<IReturnShipment>;
	@Input() done!: (shipment: IReturnShipment) => void;
	@Input() refused!: (error: unknown) => void;

	protected readonly trackingMaxLength = REASON_MAX_LENGTH;
	protected readonly shippingOptions = toSignal(this.lookup.shippingOptions(), {
		initialValue: [] as INamedOption[]
	});
	protected readonly warehouses = toSignal(this.lookup.warehouses(), { initialValue: [] as INamedOption[] });

	protected readonly shippingOptionId = signal<ID | null>(null);
	protected readonly warehouseId = signal<ID | null>(null);
	protected readonly trackingNumber = signal('');
	/** The route takes no `Idempotency-Key`, so a second request would be a second shipment. */
	protected readonly attempt = new Attempt<IShipReturnBody, IReturnShipment>({
		submit: (body) => this.submit(body),
		done: (shipment) => {
			this.done(shipment);
			this.ref.close();
		},
		refused: (error) => this.refused(error),
		closed: this.ref.onClose,
		canRepeat: false
	});

	ngOnInit(): void {
		this.shippingOptionId.set(this.record.shippingOptionId ?? null);
		this.warehouseId.set(this.record.warehouseId ?? null);
	}

	protected confirm(): void {
		if (this.attempt.inactive()) return;
		this.attempt.send({
			shippingOptionId: this.shippingOptionId() ?? undefined,
			warehouseId: this.warehouseId() ?? undefined,
			trackingNumber: this.trackingNumber().trim()
		});
	}

	protected cancel(): void {
		this.ref.close();
	}
}
