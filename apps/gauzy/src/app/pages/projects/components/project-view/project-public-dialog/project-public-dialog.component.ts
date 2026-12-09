import { ChangeDetectionStrategy, Component, inject, Input } from '@angular/core';
import { NbButtonModule, NbCardModule, NbDialogRef, NbIconModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';

/**
 * Asks before a project is made public, drawn as the archive confirmation: which project it is, and who will see it.
 *
 * Closes with `'ok'` when confirmed, and with nothing otherwise.
 */
@Component({
	selector: 'ga-project-public-dialog',
	standalone: true,
	imports: [NbButtonModule, NbCardModule, NbIconModule, TranslatePipe],
	templateUrl: './project-public-dialog.component.html',
	styleUrls: ['./project-public-dialog.component.scss'],
	changeDetection: ChangeDetectionStrategy.OnPush
})
export class ProjectPublicDialogComponent {
	private readonly dialogRef = inject<NbDialogRef<ProjectPublicDialogComponent>>(NbDialogRef);

	@Input() name: string;

	close(): void {
		this.dialogRef.close();
	}

	confirm(): void {
		this.dialogRef.close('ok');
	}
}
