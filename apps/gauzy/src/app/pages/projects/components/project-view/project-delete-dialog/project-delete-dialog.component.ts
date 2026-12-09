import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, Input, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NbButtonModule, NbCardModule, NbCheckboxModule, NbDialogRef, NbIconModule, NbInputModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { IOrganizationProject } from '@gauzy/contracts';
import { API_PREFIX, toParams } from '@gauzy/ui-core/common';
import { OrganizationProjectsService } from '@gauzy/ui-core/core';
import { IProjectQuickLookCard } from '../../project-quick-look/project-quick-look.component';
import { isSameName } from './project-delete-name';

/**
 * Asks before a project is deleted: which project it is and what goes with it, then its exact name typed and a box
 * ticked before Delete is enabled. Cancel and the close button take no confirmation.
 *
 * Closes with `'ok'` when the delete is confirmed, and with nothing otherwise.
 */
@Component({
	selector: 'ga-project-delete-dialog',
	standalone: true,
	imports: [FormsModule, NbButtonModule, NbCardModule, NbCheckboxModule, NbIconModule, NbInputModule, TranslatePipe],
	templateUrl: './project-delete-dialog.component.html',
	styleUrls: ['./project-delete-dialog.component.scss'],
	changeDetection: ChangeDetectionStrategy.OnPush
})
export class ProjectDeleteDialogComponent implements OnInit {
	private readonly dialogRef = inject<NbDialogRef<ProjectDeleteDialogComponent>>(NbDialogRef);
	private readonly projectsService = inject(OrganizationProjectsService);
	private readonly http = inject(HttpClient);

	@Input() project: IOrganizationProject;
	/** Its logo and initials, as the page shows them. */
	@Input() card: IProjectQuickLookCard;

	/** What goes with the project; `null` while it is read, and when it could not be. */
	readonly taskCount = signal<number | null>(null);
	readonly memberCount = signal<number | null>(null);

	readonly typedName = signal('');
	readonly acknowledged = signal(false);

	get canDelete(): boolean {
		return this.acknowledged() && isSameName(this.typedName(), this.project.name);
	}

	ngOnInit(): void {
		void this.loadTaskCount();
		void this.loadMemberCount();
	}

	close(): void {
		this.dialogRef.close();
	}

	delete(): void {
		if (this.canDelete) {
			this.dialogRef.close('ok');
		}
	}

	private async loadTaskCount(): Promise<void> {
		const { id: projectId, organizationId, tenantId } = this.project;
		try {
			const params = toParams({ organizationId, tenantId, projectId });
			this.taskCount.set(await firstValueFrom(this.http.get<number>(`${API_PREFIX}/tasks/count`, { params })));
		} catch {
			// The dialog shows no count.
		}
	}

	private async loadMemberCount(): Promise<void> {
		try {
			const project = await firstValueFrom(this.projectsService.getById(this.project.id, ['members']));
			this.memberCount.set(project?.members?.length ?? null);
		} catch {
			// The dialog shows no count.
		}
	}
}
