import { ChangeDetectionStrategy, Component } from '@angular/core';

/** A key result as the drawing shows it: its progress, in the status the Goals page gives it. */
interface IDrawnKeyResult {
	progress: number;
	status: 'success' | 'info' | 'warning';
	nameWidth: number;
}

/**
 * An illustrated card beside the general settings: a desktop computer showing an objective and its key results.
 * The drawing is plain HTML in theme colours, like the ones of the downloads page, so it follows every theme.
 */
@Component({
	selector: 'ga-goal-settings-guide',
	templateUrl: './goal-settings-guide.component.html',
	styleUrls: ['./goal-settings-guide.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class GoalSettingsGuideComponent {
	readonly keyResults: IDrawnKeyResult[] = [
		{ progress: 90, status: 'success', nameWidth: 58 },
		{ progress: 64, status: 'info', nameWidth: 70 },
		{ progress: 38, status: 'warning', nameWidth: 48 }
	];
}
