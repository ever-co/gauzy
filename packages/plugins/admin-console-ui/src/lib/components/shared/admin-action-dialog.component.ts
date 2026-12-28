import { ChangeDetectionStrategy, Component, ElementRef, inject, Input, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NbButtonModule, NbCardModule, NbDialogRef, NbDialogService, NbInputModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { Observable } from 'rxjs';
import { changeRefusalKey, errorCodeOf, errorMessageOf } from '../../common/console-refusal';
import { AdminInactiveDirective } from './admin-inactive.directive';

/** What a change asks before it is made. */
export interface IAdminActionQuestion<T> {
	titleKey: string;
	messageKey: string;
	params?: Record<string, unknown>;
	confirmKey: string;
	/** A change that cannot be taken back. */
	danger?: boolean;
	/** The longest reason the API keeps; without it no reason is asked for. */
	reasonMaxLength?: number;
	/** Makes the change; the dialog stays open, with what was typed, until it is made. */
	submit: (reason: string) => Observable<T>;
	/** The change is made. Told of it even when the dialog was closed with Escape meanwhile. */
	done: (answer: T) => void;
	/** The API refused it, which mostly means that the page behind the dialog is out of date. */
	refused?: () => void;
}

/**
 * Asks before a change, with the reason the API requires, and makes it. A refusal is shown in the dialog, which keeps
 * the reason typed; it closes once the change is made.
 */
@Component({
	selector: 'ngx-admin-action-dialog',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [AdminInactiveDirective, FormsModule, NbButtonModule, NbCardModule, NbInputModule, TranslatePipe],
	template: `
		<form (ngSubmit)="confirm()">
			<nb-card
				class="dialog"
				role="dialog"
				aria-modal="true"
				aria-labelledby="admin-action-title"
				data-test="action-dialog"
			>
				<nb-card-header>
					<h5 id="admin-action-title">{{ question.titleKey | translate: question.params }}</h5>
				</nb-card-header>
				<nb-card-body>
					<p>{{ question.messageKey | translate: question.params }}</p>
					@if (question.reasonMaxLength) {
						<label class="field" for="admin-action-reason">{{
							'ADMIN_CONSOLE.DIALOG.REASON' | translate
						}}</label>
						<textarea
							#reasonField
							nbInput
							fullWidth
							id="admin-action-reason"
							name="reason"
							rows="3"
							data-test="reason"
							aria-describedby="admin-action-reason-problem"
							[attr.aria-invalid]="reasonMissing()"
							[maxlength]="question.reasonMaxLength"
							[ngModel]="reason()"
							(ngModelChange)="typeReason($event)"
						></textarea>
						<p class="problem" id="admin-action-reason-problem" role="alert">
							@if (reasonMissing()) {
								<span data-test="reason-missing">{{
									'ADMIN_CONSOLE.DIALOG.REASON_REQUIRED' | translate
								}}</span>
							}
						</p>
					}
					@if (problemKey(); as key) {
						<div class="problem" role="alert" data-test="problem">
							<p>{{ key | translate }}</p>
							@if (problemDetail(); as detail) {
								<p class="detail">{{ detail }}</p>
							}
						</div>
					}
				</nb-card-body>
				<nb-card-footer class="actions">
					<button nbButton size="small" status="basic" type="button" data-test="cancel" (click)="cancel()">
						{{ 'BUTTONS.CANCEL' | translate }}
					</button>
					<button
						nbButton
						size="small"
						type="submit"
						data-test="confirm"
						[status]="question.danger ? 'danger' : 'primary'"
						[ngxAdminInactive]="saving()"
					>
						{{ (saving() ? 'ADMIN_CONSOLE.DIALOG.WORKING' : question.confirmKey) | translate }}
					</button>
				</nb-card-footer>
			</nb-card>
		</form>
	`,
	styles: [
		`
			.dialog {
				width: min(30rem, 92vw);
				margin: 0;
				text-align: start;
			}
			h5,
			p {
				margin: 0;
			}
			.field {
				display: block;
				margin: 1rem 0 0.25rem;
				font-size: 0.75rem;
				line-height: 1rem;
				color: var(--text-hint-color);
			}
			.problem {
				margin-top: 0.5rem;
				font-size: 0.75rem;
				line-height: 1rem;
				color: var(--text-danger-color);
			}
			.problem p {
				font: inherit;
			}
			.detail {
				margin-top: 0.25rem;
				color: var(--text-hint-color);
				overflow-wrap: anywhere;
			}
			.actions {
				display: flex;
				justify-content: flex-end;
				gap: 0.5rem;
			}
		`
	]
})
export class AdminActionDialogComponent {
	private readonly ref = inject(NbDialogRef) as NbDialogRef<AdminActionDialogComponent>;
	private readonly reasonField = viewChild<ElementRef<HTMLTextAreaElement>>('reasonField');

	@Input() question!: IAdminActionQuestion<unknown>;

	protected readonly reason = signal('');
	protected readonly reasonMissing = signal(false);
	protected readonly saving = signal(false);
	protected readonly problemKey = signal<string | null>(null);
	protected readonly problemDetail = signal<string | null>(null);

	protected typeReason(reason: string): void {
		this.reason.set(reason);
		if (reason.trim()) this.reasonMissing.set(false);
	}

	protected confirm(): void {
		if (this.saving()) return;
		const reason = this.reason().trim();
		if (this.question.reasonMaxLength && !reason) {
			this.reasonMissing.set(true);
			this.reasonField()?.nativeElement.focus();
			return;
		}
		this.saving.set(true);
		this.problemKey.set(null);
		this.question.submit(reason).subscribe({
			next: (answer) => {
				this.question.done(answer);
				this.ref.close();
			},
			error: (error: unknown) => {
				this.saving.set(false);
				this.problemKey.set(changeRefusalKey(errorCodeOf(error)));
				this.problemDetail.set(errorMessageOf(error));
				this.question.refused?.();
			}
		});
	}

	protected cancel(): void {
		this.ref.close();
	}
}

/** Asks the question. A click beside the dialog does not close it, so a reason half typed is not lost. */
export function askAdminAction<T>(dialogs: NbDialogService, question: IAdminActionQuestion<T>): void {
	dialogs.open(AdminActionDialogComponent, {
		context: { question: question as IAdminActionQuestion<unknown> },
		closeOnBackdropClick: false
	});
}
