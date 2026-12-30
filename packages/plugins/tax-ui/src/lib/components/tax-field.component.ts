import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';

/**
 * One labelled field: the control goes inside, its hint or its error below. The control names the text through
 * `aria-describedby="<controlId>-note"`.
 */
@Component({
	selector: 'ngx-tax-field',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [TranslatePipe],
	template: `
		<label class="label" [attr.for]="controlId()">
			{{ label() | translate }}
			@if (required()) {
				<span class="required" aria-hidden="true">*</span>
			}
		</label>
		<ng-content></ng-content>
		@if (error(); as key) {
			<p class="error" role="alert" [id]="noteId()" [attr.data-test]="'error-' + controlId()">
				{{ key | translate }}
			</p>
		} @else if (hint(); as key) {
			<p class="hint" [id]="noteId()">{{ key | translate }}</p>
		}
	`,
	styles: `
		:host {
			display: block;
			min-width: 0;
		}

		.label {
			display: block;
			margin: 0 0 0.25rem;
			font-size: 0.75rem;
			font-weight: 500;
			line-height: 1.125rem;
			color: var(--text-basic-color);
		}

		.hint,
		.error {
			margin: 0.25rem 0 0;
			font-size: 0.75rem;
			line-height: 1.125rem;
		}

		.hint {
			color: var(--text-hint-color);
		}

		.required,
		.error {
			color: var(--color-danger-default);
		}
	`
})
export class TaxFieldComponent {
	/** The translation key of the label. */
	readonly label = input.required<string>();
	readonly controlId = input.required<string>();
	readonly hint = input<string | null>(null);
	readonly error = input<string | null | undefined>(null);
	readonly required = input(false);

	protected readonly noteId = computed(() => `${this.controlId()}-note`);
	/** The text below the control, for one that cannot name it itself; empty when there is none. */
	readonly describedBy = computed(() => (this.error() || this.hint() ? this.noteId() : ''));
}
