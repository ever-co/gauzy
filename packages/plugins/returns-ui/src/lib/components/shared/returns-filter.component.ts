import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { NbButtonModule, NbSelectModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';

/** The title of a list page, the state it is narrowed to, and reading it again. */
@Component({
	selector: 'ngx-returns-filter',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbButtonModule, NbSelectModule, TranslatePipe],
	template: `
		<div class="page-header">
			<h5 class="page-title">{{ titleKey() | translate }}</h5>
			<div class="controls">
				<nb-select
					size="small"
					data-test="status-filter"
					[attr.aria-label]="'RETURNS.FILTER.STATE' | translate"
					[selected]="status()"
					(selectedChange)="filter.emit($event)"
				>
					<nb-option value="">{{ 'RETURNS.FILTER.ANY' | translate }}</nb-option>
					@for (one of statuses(); track one) {
						<nb-option [value]="one">{{ 'RETURNS.STATUS.' + one | translate }}</nb-option>
					}
				</nb-select>
				<button nbButton size="small" status="basic" type="button" data-test="refresh" (click)="refresh.emit()">
					{{ 'BUTTONS.REFRESH' | translate }}
				</button>
			</div>
		</div>
	`,
	styleUrl: './returns-filter.component.scss'
})
export class ReturnsFilterComponent {
	readonly titleKey = input.required<string>();
	readonly statuses = input.required<readonly string[]>();
	readonly status = input.required<string>();
	readonly filter = output<string>();
	readonly refresh = output<void>();
}
