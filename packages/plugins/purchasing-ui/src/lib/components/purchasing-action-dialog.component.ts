import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NbButtonModule, NbCardModule, NbDialogRef, NbInputModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { Observable } from 'rxjs';
import { PurchasingError, purchasingError } from '../purchasing-ui.helpers';
import { focusFirstField } from './focus-first-field';
import { PurchasingErrorComponent } from './purchasing-error.component';

/** What a step asks before it is taken (translation keys), and the request it makes. */
export interface PurchasingActionContext {
	text: string;
	/** The step, as its button says it; the dialog's heading as well. */
	confirm: string;
	params?: Record<string, unknown>;
	danger?: boolean;
	/** A note or a reason the user may give. */
	field?: { label: string; hint?: string };
	run: (text: string | undefined) => Observable<unknown>;
}

/** How these dialogs are opened: closing one is the dialog's own decision. */
export const PURCHASING_DIALOG_OPTIONS = { closeOnBackdropClick: false, closeOnEsc: false } as const;

/** What the page learns from the dialog: the step was taken, or it was refused and the page may be out of date. */
export type PurchasingActionResult = 'done' | 'refused' | undefined;

/**
 * Asks before a step is taken, takes it, and stays open with the reason when the API refuses, so that what was typed
 * is not lost.
 */
@Component({
	selector: 'ngx-purchasing-action-dialog',
	changeDetection: ChangeDetectionStrategy.OnPush,
	// Escape closes it as Nebular's own dialogs do, but not while the step is being taken.
	host: { '(document:keyup.escape)': 'dismiss()' },
	imports: [FormsModule, NbButtonModule, NbCardModule, NbInputModule, TranslatePipe, PurchasingErrorComponent],
	template: `
		<nb-card class="dialog" data-test="action-dialog">
			<nb-card-header>{{ context.confirm | translate }}</nb-card-header>
			<nb-card-body>
				<ngx-purchasing-error [error]="error()"></ngx-purchasing-error>
				<p>{{ context.text | translate: context.params }}</p>
				@if (context.field; as field) {
					<div class="field">
						<label for="purchasing-action-text">{{ field.label | translate }}</label>
						<textarea
							nbInput
							fullWidth
							rows="3"
							id="purchasing-action-text"
							data-test="action-text"
							[ngModel]="text()"
							(ngModelChange)="text.set($event)"
						></textarea>
						@if (field.hint) {
							<p class="hint">{{ field.hint | translate }}</p>
						}
					</div>
				}
			</nb-card-body>
			<nb-card-footer>
				<button nbButton ghost type="button" data-test="action-dismiss" [disabled]="busy()" (click)="dismiss()">
					{{ 'PURCHASING.ACTIONS.DISMISS' | translate }}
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
	styleUrl: '../purchasing-ui.scss'
})
export class PurchasingActionDialogComponent {
	private readonly ref = inject<NbDialogRef<PurchasingActionDialogComponent>>(NbDialogRef);

	/** Set by `NbDialogService.open(…, { context })`. */
	context!: PurchasingActionContext;

	readonly text = signal('');
	readonly busy = signal(false);
	readonly error = signal<PurchasingError | null>(null);

	constructor() {
		focusFirstField();
	}

	confirm(): void {
		if (this.busy()) {
			return;
		}
		this.busy.set(true);
		this.error.set(null);
		this.context.run(this.text().trim() || undefined).subscribe({
			next: () => this.ref.close('done' satisfies PurchasingActionResult),
			error: (error: unknown) => {
				this.busy.set(false);
				this.error.set(purchasingError(error));
			}
		});
	}

	dismiss(): void {
		if (this.busy()) {
			return;
		}
		this.ref.close((this.error() ? 'refused' : undefined) satisfies PurchasingActionResult);
	}
}
