import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { NbCardModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { ADMIN_CONSOLE_LINK } from '../../admin-console-ui.constants';
import { ADMIN_AREAS } from '../../admin-console-ui.areas';
import { AdminConsoleAccessService } from '../../services/admin-console-access.service';

/**
 * Settings → Administration: the console's title and its section menu, with the page beside them. The menu names only
 * the areas the person may open, and drops the installation's areas once the API said they do not operate it.
 */
@Component({
	selector: 'ngx-admin-console-shell',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbCardModule, RouterLink, RouterLinkActive, RouterOutlet, TranslatePipe],
	providers: [AdminConsoleAccessService],
	template: `
		<nb-card class="card-scroll">
			<nb-card-header>
				<h4 class="title">
					<span class="menu-setting">{{ 'MENU.SETTINGS' | translate }}/ </span
					>{{ 'ADMIN_CONSOLE.TITLE' | translate }}
				</h4>
				<nav class="sections" data-test="sections" [attr.aria-label]="'ADMIN_CONSOLE.TITLE' | translate">
					<a
						[routerLink]="home"
						routerLinkActive="active"
						ariaCurrentWhenActive="page"
						[routerLinkActiveOptions]="{ exact: true }"
						data-test="section-overview"
						>{{ 'ADMIN_CONSOLE.OVERVIEW.TITLE' | translate }}</a
					>
					@for (area of areas(); track area.key) {
						<a
							[routerLink]="[home, area.path]"
							routerLinkActive="active"
							ariaCurrentWhenActive="page"
							[attr.data-test]="'section-' + area.path"
							>{{ area.titleKey | translate }}</a
						>
					}
				</nav>
			</nb-card-header>
			<nb-card-body>
				<router-outlet></router-outlet>
			</nb-card-body>
		</nb-card>
	`,
	styleUrl: './admin-console-shell.component.scss'
})
export class AdminConsoleShellComponent {
	private readonly access = inject(AdminConsoleAccessService);

	protected readonly home = ADMIN_CONSOLE_LINK;
	protected readonly areas = computed(() =>
		ADMIN_AREAS.filter((area) => (area.needsManage ? this.access.canManageJobs() : this.access.canViewJobs()))
	);
}
