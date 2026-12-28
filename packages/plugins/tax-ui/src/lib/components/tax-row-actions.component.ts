import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';
import { NbButtonModule, NbIconModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';

/** The actions of one record in a list. Deleting asks once more, in the row. */
@Component({
	selector: 'ngx-tax-row-actions',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbButtonModule, NbIconModule, TranslatePipe],
	template: `
		@if (deleted()) {
			@if (canEdit()) {
				<button
					nbButton
					ghost
					size="tiny"
					type="button"
					data-test="recover"
					[disabled]="busy()"
					[attr.aria-label]="('TAX_ENGINE.COMMON.RECOVER' | translate) + ': ' + name()"
					(click)="recover.emit()"
				>
					{{ 'TAX_ENGINE.COMMON.RECOVER' | translate }}
				</button>
			}
		} @else if (confirming()) {
			<span class="question">{{ question() | translate }}</span>
			<button
				nbButton
				size="tiny"
				status="danger"
				type="button"
				data-test="confirm-delete"
				[disabled]="busy()"
				[attr.aria-label]="('TAX_ENGINE.COMMON.DELETE' | translate) + ': ' + name()"
				(click)="confirming.set(false); remove.emit()"
			>
				{{ 'TAX_ENGINE.COMMON.DELETE' | translate }}
			</button>
			<button
				nbButton
				outline
				size="tiny"
				status="basic"
				type="button"
				data-test="keep"
				(click)="confirming.set(false)"
			>
				{{ 'TAX_ENGINE.COMMON.KEEP' | translate }}
			</button>
		} @else {
			<button
				nbButton
				ghost
				size="tiny"
				type="button"
				data-test="open"
				[disabled]="busy()"
				[attr.aria-label]="
					((canEdit() ? 'TAX_ENGINE.COMMON.EDIT' : 'TAX_ENGINE.COMMON.VIEW') | translate) + ': ' + name()
				"
				(click)="open.emit()"
			>
				<nb-icon [icon]="canEdit() ? 'edit-outline' : 'eye-outline'"></nb-icon>
			</button>
			@if (canEdit()) {
				<button
					nbButton
					ghost
					size="tiny"
					status="danger"
					type="button"
					data-test="delete"
					[disabled]="busy()"
					[attr.aria-label]="('TAX_ENGINE.COMMON.DELETE' | translate) + ': ' + name()"
					(click)="confirming.set(true)"
				>
					<nb-icon icon="trash-2-outline"></nb-icon>
				</button>
			}
		}
	`,
	styles: `
		:host {
			display: inline-flex;
			align-items: center;
			gap: 0.25rem;
		}

		.question {
			margin-inline-end: 0.25rem;
			color: var(--text-basic-color);
		}
	`
})
export class TaxRowActionsComponent {
	readonly name = input.required<string>();
	/** What it asks before it deletes, as a translation key. */
	readonly question = input('TAX_ENGINE.COMMON.CONFIRM_DELETE');
	readonly deleted = input(false);
	readonly canEdit = input(false);
	readonly busy = input(false);
	readonly open = output<void>();
	readonly remove = output<void>();
	readonly recover = output<void>();

	protected readonly confirming = signal(false);
}
