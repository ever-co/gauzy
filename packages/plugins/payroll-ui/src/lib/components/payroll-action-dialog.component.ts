import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { NbButtonModule, NbCardModule, NbDialogRef } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { Observable } from 'rxjs';
import { PayrollError, payrollError } from '../payroll-ui.helpers';
import { PayrollErrorComponent } from './payroll-error.component';

/** What a step asks before it is taken (translation keys), and the request it makes. */
export interface PayrollActionContext {
	text: string;
	params?: Record<string, string>;
	/** The step, as its button says it; the dialog's heading as well. */
	confirm: string;
	danger?: boolean;
	run: () => Observable<unknown>;
}

/** How these dialogs are opened: closing one is the dialog's own decision. */
export const PAYROLL_DIALOG_OPTIONS = { closeOnBackdropClick: false, closeOnEsc: false } as const;

/** What the page learns from the dialog: the step was taken, or it was refused and the page may be out of date. */
export type PayrollActionResult = 'done' | 'refused' | undefined;

/** Asks before a step is taken, takes it, and stays open with the reason when the API refuses. */
@Component({
	selector: 'ngx-payroll-action-dialog',
	changeDetection: ChangeDetectionStrategy.OnPush,
	// Escape closes it as Nebular's own dialogs do, but not while the step is being taken.
	host: { '(document:keyup.escape)': 'dismiss()' },
	imports: [NbButtonModule, NbCardModule, TranslatePipe, PayrollErrorComponent],
	template: `
		<nb-card class="dialog" data-test="action-dialog">
			<nb-card-header>{{ context.confirm | translate }}</nb-card-header>
			<nb-card-body>
				<ngx-payroll-error [error]="error()"></ngx-payroll-error>
				<p data-test="action-text">{{ context.text | translate: context.params }}</p>
			</nb-card-body>
			<nb-card-footer>
				<button nbButton ghost type="button" data-test="action-dismiss" [disabled]="busy()" (click)="dismiss()">
					{{ 'PAYROLL.ACTIONS.DISMISS' | translate }}
				</button>
				<button
					nbButton
					type="button"
					data-test="action-confirm"
					[status]="context.danger ? 'danger' : 'primary'"
					[disabled]="busy()"
					(click)="confirm()"
				>
					{{ context.confirm | translate }}
				</button>
			</nb-card-footer>
		</nb-card>
	`,
	styleUrl: '../payroll-ui.scss'
})
export class PayrollActionDialogComponent {
	private readonly ref = inject<NbDialogRef<PayrollActionDialogComponent>>(NbDialogRef);

	/** Set by `NbDialogService.open(…, { context })`. */
	context!: PayrollActionContext;

	readonly busy = signal(false);
	readonly error = signal<PayrollError | null>(null);

	confirm(): void {
		if (this.busy()) {
			return;
		}
		this.busy.set(true);
		this.error.set(null);
		this.context.run().subscribe({
			next: () => this.ref.close('done' satisfies PayrollActionResult),
			error: (error: unknown) => {
				this.busy.set(false);
				this.error.set(payrollError(error));
			}
		});
	}

	dismiss(): void {
		if (this.busy()) {
			return;
		}
		this.ref.close((this.error() ? 'refused' : undefined) satisfies PayrollActionResult);
	}
}
