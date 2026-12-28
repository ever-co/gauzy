import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { NbCardModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { filter, map } from 'rxjs';
import { RETURNS_LINK } from '../../returns-ui.constants';
import { RETURNS_SECTIONS, sectionAt } from '../../returns-ui.sections';
import { ReturnsAccessService } from '../../services/returns-access.service';

/** Sales → Returns: the title and the menu of the desk, which names only the pages the person may open. */
@Component({
	selector: 'ngx-returns-shell',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbCardModule, RouterLink, RouterOutlet, TranslatePipe],
	template: `
		<nb-card class="card-scroll">
			<nb-card-header>
				<h4 class="title">
					<span class="menu-setting">{{ 'MENU.SALES' | translate }}/ </span>{{ 'RETURNS.TITLE' | translate }}
				</h4>
				@if (sections().length > 1) {
					<nav class="sections" data-test="sections" [attr.aria-label]="'RETURNS.TITLE' | translate">
						@for (section of sections(); track section.key) {
							<a
								[routerLink]="section.path ? [home, section.path] : [home]"
								[class.active]="section.key === current()"
								[attr.aria-current]="section.key === current() ? 'page' : null"
								[attr.data-test]="'section-' + section.key"
								>{{ section.titleKey | translate }}</a
							>
						}
					</nav>
				}
			</nb-card-header>
			<nb-card-body>
				<router-outlet></router-outlet>
			</nb-card-body>
		</nb-card>
	`,
	styleUrl: './returns-shell.component.scss'
})
export class ReturnsShellComponent {
	private readonly access = inject(ReturnsAccessService);
	private readonly router = inject(Router);
	private readonly url = toSignal(
		this.router.events.pipe(
			filter((event) => event instanceof NavigationEnd),
			map(() => this.router.url)
		),
		{ initialValue: this.router.url }
	);

	protected readonly home = RETURNS_LINK;
	protected readonly current = computed(() => sectionAt(this.url()));
	protected readonly sections = computed(() =>
		RETURNS_SECTIONS.filter((section) => this.access.holds(section.permission))
	);
}
