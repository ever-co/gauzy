import { ChangeDetectionStrategy, Component, Input, inject } from '@angular/core';
import { NbButtonModule, NbCardModule, NbDialogRef, NbIconModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';

let nextId = 0;

/**
 * The Goals pages' delete (or archive) confirmation: a warning icon beside the title, the message under it, and Cancel /
 * Delete (or Archive) on the trailing edge. Cancel comes first so it takes the dialog's initial focus. Closes with `'yes'`
 * or `'no'`, like the shared alert dialog it stands in for.
 */
@Component({
	selector: 'ga-goal-delete-confirm',
	templateUrl: './delete-confirm.component.html',
	styleUrls: ['./delete-confirm.component.scss'],
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbCardModule, NbButtonModule, NbIconModule, TranslatePipe]
})
export class GoalDeleteConfirmComponent {
	/** `archive` asks before an archive, which can be undone: a warning, and Archive in place of Delete. */
	@Input() data: { title?: string; message?: string; action?: 'delete' | 'archive' };
	/** Draws its text a step smaller. */
	@Input() compact = false;

	readonly titleId = `ga-goal-delete-confirm-title-${++nextId}`;
	readonly messageId = `ga-goal-delete-confirm-message-${nextId}`;

	get isArchive(): boolean {
		return this.data?.action === 'archive';
	}

	private readonly dialogRef = inject<NbDialogRef<GoalDeleteConfirmComponent>>(NbDialogRef);

	close(answer: 'yes' | 'no'): void {
		this.dialogRef.close(answer);
	}
}
