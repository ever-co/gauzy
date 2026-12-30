import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { NbCardModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';

/** What the main process keeps about the signed-in user (the `auth` of `app_setting`), as far as it is measured. */
export interface IMeasuredSettings {
	isLogout?: boolean;
	timeTrackingControls?: boolean;
	measureActivityLevel?: boolean;
	allowScreenshotCapture?: boolean;
	allowTrackInactivity?: boolean;
	inactivityTimeLimit?: number;
	activityProofDuration?: number;
	isRemoveIdleTime?: boolean;
}

/**
 * States in plain words what the timer measures: screenshots, activity level and inactivity, read-only.
 *
 * It reads the settings the main process applies, not the server, so it says the same offline and never differs from
 * what the timer does. It shows nothing until the organization has the time tracking controls.
 */
@Component({
	selector: 'ngx-what-is-measured',
	templateUrl: './what-is-measured.component.html',
	styleUrls: ['./what-is-measured.component.scss'],
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbCardModule, TranslatePipe]
})
export class WhatIsMeasuredComponent {
	readonly settings = input<IMeasuredSettings | null>(null);
	/** Minutes between two screenshots. */
	readonly updatePeriod = input<number>();
	readonly randomScreenshotTime = input(false);

	readonly isShown = computed(() => {
		const settings = this.settings();
		return !!settings?.timeTrackingControls && !settings.isLogout;
	});

	readonly screenshots = computed(() => {
		if (!this.settings()?.allowScreenshotCapture) {
			return 'TIMER_TRACKER.WHAT_IS_MEASURED.SCREENSHOTS_OFF';
		}
		return this.randomScreenshotTime()
			? 'TIMER_TRACKER.WHAT_IS_MEASURED.SCREENSHOTS_RANDOM'
			: 'TIMER_TRACKER.WHAT_IS_MEASURED.SCREENSHOTS_EVERY';
	});

	readonly activityLevel = computed(() =>
		this.settings()?.measureActivityLevel === false
			? 'TIMER_TRACKER.WHAT_IS_MEASURED.ACTIVITY_LEVEL_OFF'
			: 'TIMER_TRACKER.WHAT_IS_MEASURED.ACTIVITY_LEVEL_ON'
	);

	/** Minutes without input before the timer asks, and minutes it then waits for an answer. */
	readonly inactivityLimits = computed(() => ({
		limit: this.settings()?.inactivityTimeLimit,
		proof: this.settings()?.activityProofDuration
	}));
}
