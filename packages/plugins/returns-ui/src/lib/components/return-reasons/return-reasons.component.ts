import {
	ChangeDetectionStrategy,
	Component,
	computed,
	DestroyRef,
	effect,
	inject,
	signal,
	untracked
} from '@angular/core';
import { NbButtonModule, NbDialogService } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { Subscription } from 'rxjs';
import { ID, IPagination, PermissionsEnum } from '@gauzy/contracts';
import { pageRead } from '../../common/page-read';
import { isOffered, reasonRows } from '../../common/reason-tree';
import { IReturnReason } from '../../models/returns.model';
import { ReturnsAccessService } from '../../services/returns-access.service';
import { ReturnsApiService } from '../../services/returns-api.service';
import { ReturnsInactiveDirective } from '../shared/returns-inactive.directive';
import { ReturnsNoticeComponent } from '../shared/returns-notice.component';
import { ReturnsProblemComponent } from '../shared/returns-problem.component';
import { ReasonDialogComponent } from './reason-dialog.component';

/**
 * Sales → Returns → Return reasons: the list a return is filed under. A reason is never deleted here, only no longer
 * offered: the returns that name it are still reported by it.
 */
@Component({
	selector: 'ngx-return-reasons',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbButtonModule, ReturnsInactiveDirective, ReturnsNoticeComponent, ReturnsProblemComponent, TranslatePipe],
	templateUrl: './return-reasons.component.html',
	styleUrl: './return-reasons.component.scss'
})
export class ReturnReasonsComponent {
	private readonly access = inject(ReturnsAccessService);
	private readonly api = inject(ReturnsApiService);
	private readonly dialogs = inject(NbDialogService);

	protected readonly read = pageRead<IPagination<IReturnReason>>();
	protected readonly rows = computed(() => reasonRows(this.read.answer()?.items ?? []));
	protected readonly canEdit = computed(() => this.access.holds(PermissionsEnum.RETURNS_CREATE));

	/** The reason being switched on or off; one at a time, so an answer is never taken for another one's. */
	protected readonly switching = signal<ID | null>(null);
	protected readonly problem = signal<unknown>(null);
	protected readonly outcome = signal<{ key: string; label: string } | null>(null);
	private change?: Subscription;

	protected readonly isOffered = isOffered;

	constructor() {
		inject(DestroyRef).onDestroy(() => this.change?.unsubscribe());
		effect(() => {
			if (!this.access.organizationId()) return;
			untracked(() => {
				this.read.clear();
				this.change?.unsubscribe();
				this.switching.set(null);
				this.problem.set(null);
				this.outcome.set(null);
				this.load();
			});
		});
	}

	protected load(): void {
		this.read.start(this.api.reasons());
	}

	protected add(): void {
		this.openDialog(null);
	}

	protected edit(reason: IReturnReason): void {
		this.openDialog(reason);
	}

	/** Offers a reason again, or stops offering it. Both can be taken back, so neither asks first. */
	protected toggle(reason: IReturnReason): void {
		if (this.switching()) return;
		const isOn = isOffered(reason);
		this.switching.set(reason.id);
		this.problem.set(null);
		this.outcome.set(null);
		this.change = (isOn ? this.api.deactivateReason(reason.id) : this.api.activateReason(reason.id)).subscribe({
			next: () => {
				this.switching.set(null);
				this.finish(isOn ? 'RETURNS.REASONS.DEACTIVATED' : 'RETURNS.REASONS.ACTIVATED', reason.label);
			},
			error: (error: unknown) => {
				this.switching.set(null);
				this.problem.set(error);
				this.load();
			}
		});
	}

	private openDialog(reason: IReturnReason | null): void {
		this.problem.set(null);
		this.dialogs.open(ReasonDialogComponent, {
			context: {
				reason,
				parents: this.rows()
					.filter((row) => !row.isVariant && isOffered(row.reason))
					.map((row) => row.reason),
				done: (label) => this.finish(reason ? 'RETURNS.REASONS.SAVED' : 'RETURNS.REASONS.ADDED', label)
			},
			closeOnBackdropClick: false
		});
	}

	private finish(key: string, label: string): void {
		this.outcome.set({ key, label });
		this.load();
	}
}
