import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, OnInit } from '@angular/core';
import { RouterLink } from '@angular/router';
import { NbButtonModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { ADMIN_CONSOLE_LINK, ADMIN_JOBS_PATH } from '../../admin-console-ui.constants';
import { consoleRead } from '../../common/console-read';
import { IConsoleWorker } from '../../models/admin-console.model';
import { AdminConsoleAccessService } from '../../services/admin-console-access.service';
import { AdminConsoleApiService } from '../../services/admin-console-api.service';
import { AdminFormatService } from '../../services/admin-format.service';
import { AdminNoticeComponent } from '../shared/admin-notice.component';
import { AdminStatusComponent } from '../shared/admin-status.component';

/**
 * Workers: each process of the installation that reports its heartbeat, whether it still does, its release, and the
 * jobs and queues it serves. A process that went silent stays listed with the last it reported.
 */
@Component({
	selector: 'ngx-admin-workers',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [AdminNoticeComponent, AdminStatusComponent, DatePipe, NbButtonModule, RouterLink, TranslatePipe],
	templateUrl: './admin-workers.component.html',
	styleUrl: './admin-workers.component.scss'
})
export class AdminWorkersComponent implements OnInit {
	private readonly api = inject(AdminConsoleApiService);
	private readonly access = inject(AdminConsoleAccessService);
	protected readonly format = inject(AdminFormatService);

	protected readonly jobsLink = `${ADMIN_CONSOLE_LINK}/${ADMIN_JOBS_PATH}`;
	protected readonly read = consoleRead<IConsoleWorker[]>();

	/** The silent ones first: they are what the page is opened for when something stopped. */
	protected readonly workers = computed(() => {
		const workers = this.read.answer();
		return workers && [...workers].sort((a, b) => Number(b.lost) - Number(a.lost));
	});

	ngOnInit(): void {
		this.load();
	}

	load(): void {
		this.read.start(this.api.workers(), this.access.noteRefusal);
	}
}
