import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { NbProgressBarModule, NbTooltipModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { clampPercent, progressStatus } from '../goal-rows';

/**
 * A progress: its percentage, its bar in the status colour, and a mark on the bar where a steady pace would be by
 * now. Used by the goals lists, and as a table cell (where the expected progress is on the row).
 */
@Component({
	selector: 'ga-goal-progress',
	templateUrl: './goal-progress.component.html',
	styleUrls: ['./goal-progress.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: true,
	imports: [NbProgressBarModule, NbTooltipModule, TranslatePipe]
})
export class GoalProgressComponent {
	/** The percentage; nothing is drawn without one. */
	@Input() value: number | null;
	/** The percentage a steady pace would have reached by now. */
	@Input() expected: number | null;
	/** What the tooltip says before the expected progress. */
	@Input() hint = '';
	/** The row, as a table cell. */
	@Input() rowData: { expectedProgress?: number | null };

	get hasValue(): boolean {
		return this.value !== null && this.value !== undefined;
	}

	get percent(): number {
		return Math.round(Number(this.value) || 0);
	}

	get barPercent(): number {
		return clampPercent(this.value);
	}

	get status(): 'warning' | 'info' | 'success' {
		return progressStatus(this.percent);
	}

	get expectedPercent(): number | null {
		return this.expected ?? this.rowData?.expectedProgress ?? null;
	}
}
