// cspell:ignore novalidate
import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { NbAlertModule, NbButtonModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';

/** The frame of a tax editor: what is being edited, why a save was refused, and the buttons. */
@Component({
	selector: 'ngx-tax-form',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbAlertModule, NbButtonModule, TranslatePipe],
	template: `
		<form
			data-test="editor"
			novalidate
			[attr.aria-label]="heading() | translate"
			(submit)="$event.preventDefault(); accept.emit()"
		>
			<h5>{{ heading() | translate }}</h5>
			<!-- Locked while saving: an edit made after Save would be lost when the editor closes. -->
			<fieldset [disabled]="saving() || readOnly()">
				<ng-content></ng-content>
			</fieldset>
			@if (failure(); as message) {
				<nb-alert status="danger" role="alert" data-test="save-error">{{ message | translate }}</nb-alert>
			}
			@if (invalid()) {
				<p class="invalid" role="alert" data-test="invalid">
					{{ 'TAX_ENGINE.ERRORS.CHECK_FIELDS' | translate }}
				</p>
			}
			<div class="buttons">
				@if (!readOnly()) {
					<button nbButton size="small" status="primary" type="submit" data-test="save" [disabled]="saving()">
						{{ 'TAX_ENGINE.COMMON.SAVE' | translate }}
					</button>
				}
				<button
					nbButton
					outline
					size="small"
					status="basic"
					type="button"
					data-test="cancel"
					[disabled]="saving()"
					(click)="dismiss.emit()"
				>
					{{ (readOnly() ? 'TAX_ENGINE.COMMON.CLOSE' : 'TAX_ENGINE.COMMON.CANCEL') | translate }}
				</button>
			</div>
		</form>
	`,
	styles: `
		form {
			max-width: 64rem;
		}

		h5 {
			margin: 0 0 1rem;
			font-size: 1rem;
			font-weight: 500;
			line-height: 1.5rem;
		}

		fieldset {
			margin: 0;
			padding: 0;
			border: 0;
			min-width: 0;
		}

		.invalid {
			margin: 0 0 1rem;
			font-size: 0.75rem;
			line-height: 1.125rem;
			color: var(--color-danger-default);
		}

		.buttons {
			display: flex;
			gap: 0.5rem;
		}
	`
})
export class TaxFormComponent {
	/** The translation key of the title. */
	readonly heading = input.required<string>();
	readonly saving = input(false);
	readonly readOnly = input(false);
	readonly invalid = input(false);
	/** The API's reason for refusing the save, or a translation key. */
	readonly failure = input<string | null>(null);
	readonly accept = output<void>();
	readonly dismiss = output<void>();
}
