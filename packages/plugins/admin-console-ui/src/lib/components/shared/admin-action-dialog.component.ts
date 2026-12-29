import { ChangeDetectionStrategy, Component, ElementRef, inject, Input, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NbButtonModule, NbCardModule, NbDialogRef, NbDialogService, NbInputModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { Observable } from 'rxjs';
import { ToastrService } from '@gauzy/ui-core/core';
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
 * the reason typed; it closes once the change is made. A dialog that was closed before the answer came tells of a
 * refusal in a toast, because the request was made and nothing else would say that it failed.
 */
@Component({
	selector: 'ngx-admin-action-dialog',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [AdminInactiveDirective, FormsModule, NbButtonModule, NbCardModule, NbInputModule, TranslatePipe],
	templateUrl: './admin-action-dialog.component.html',
	styleUrl: './admin-action-dialog.component.scss'
})
export class AdminActionDialogComponent {
	private readonly ref = inject(NbDialogRef) as NbDialogRef<AdminActionDialogComponent>;
	private readonly toastr = inject(ToastrService);
	private readonly reasonField = viewChild<ElementRef<HTMLTextAreaElement>>('reasonField');

	@Input() question!: IAdminActionQuestion<unknown>;

	protected readonly reason = signal('');
	protected readonly reasonMissing = signal(false);
	protected readonly saving = signal(false);
	protected readonly problemKey = signal<string | null>(null);
	protected readonly problemDetail = signal<string | null>(null);

	private isClosed = false;

	constructor() {
		this.ref.onClose.subscribe(() => (this.isClosed = true));
	}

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
				const problemKey = changeRefusalKey(errorCodeOf(error));
				this.problemKey.set(problemKey);
				this.problemDetail.set(errorMessageOf(error));
				if (this.isClosed) this.toastr.danger(problemKey, this.question.confirmKey);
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
