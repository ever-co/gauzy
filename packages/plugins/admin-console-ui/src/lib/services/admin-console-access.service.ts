import { computed, inject, Injectable, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { Store } from '@gauzy/ui-core/core';
import { AdminConsolePermission } from '../admin-console-ui.constants';
import { ConsoleRefusal, isOperatorRefusal } from '../common/console-refusal';

/**
 * What the signed-in person may open in the console: their permissions, less the installation pages once the API said
 * they do not operate this installation. Only the API knows who does, so its answer is taken as it comes.
 *
 * Provided by the console's shell, so it lives as long as the console is open and never outlives a sign-out.
 */
@Injectable()
export class AdminConsoleAccessService {
	private readonly store = inject(Store);
	private readonly permissions = toSignal(this.store.userRolePermissions$, { initialValue: [] });
	private readonly user = toSignal(this.store.user$, { initialValue: null });

	/** Why the API refused the installation pages, once it did. */
	readonly operatorRefusal = signal<ConsoleRefusal | null>(null);

	/** The person holds the permission; whether they operate the installation is the API's to say. */
	readonly holdsJobsView = computed(() => this.holds(AdminConsolePermission.JOBS_VIEW));
	readonly holdsJobsManage = computed(() => this.holds(AdminConsolePermission.JOBS_MANAGE));

	/** The jobs, workers and queues pages. */
	readonly canViewJobs = computed(() => this.holdsJobsView() && !this.operatorRefusal());
	/** Pause, resume and run a job, and the failed jobs page. */
	readonly canManageJobs = computed(() => this.holdsJobsManage() && !this.operatorRefusal());

	/** Keeps an answer that says the person is not the operator; any other refusal is the page's own matter. */
	readonly noteRefusal = (refusal: ConsoleRefusal): void => {
		if (isOperatorRefusal(refusal)) this.operatorRefusal.set(refusal);
	};

	/** The API names the operator by id only: the reader's own actions read as theirs, another's as an operator's. */
	operatorKey(userId: ID): string {
		return userId === this.user()?.id ? 'ADMIN_CONSOLE.BY_YOU' : 'ADMIN_CONSOLE.BY_OPERATOR';
	}

	private holds(permission: PermissionsEnum): boolean {
		return (this.permissions() ?? []).some((row) => row.permission === permission && row.enabled);
	}
}
