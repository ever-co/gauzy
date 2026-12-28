import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { NbButtonModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { AdminFormatService } from '../../services/admin-format.service';
import { IRunBucket, IRunChart } from './run-chart';

/**
 * A job's attempts and their mean duration, per day or per hour. The bars are a picture for those who see it: it is
 * announced in one sentence, and a table with the same figures opens below it.
 */
@Component({
	selector: 'ngx-admin-run-chart',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [DatePipe, NbButtonModule, TranslatePipe],
	templateUrl: './admin-run-chart.component.html',
	styleUrl: './admin-run-chart.component.scss'
})
export class AdminRunChartComponent {
	protected readonly format = inject(AdminFormatService);

	readonly chart = input.required<IRunChart>();

	protected readonly tableOpen = signal(false);

	/** `28 Dec`, or `28 Dec, 14:00` for a chart by hour. */
	protected readonly dateFormat = computed(() => (this.chart().unit === 'day' ? 'd MMM' : 'd MMM, HH:mm'));

	protected readonly mostRuns = computed(() => Math.max(0, ...this.chart().buckets.map((one) => this.totalOf(one))));
	protected readonly longestMs = computed(() =>
		Math.max(0, ...this.chart().buckets.map((one) => one.averageMs ?? 0))
	);

	/** What the picture says, for its text alternative. */
	protected readonly figures = computed(() => {
		const buckets = this.chart().buckets;
		const sum = (count: (bucket: IRunBucket) => number) => buckets.reduce((total, one) => total + count(one), 0);
		return {
			succeeded: this.format.number(sum((one) => one.succeeded)),
			failed: this.format.number(sum((one) => one.failed)),
			other: this.format.number(sum((one) => one.other))
		};
	});

	protected totalOf(bucket: IRunBucket): number {
		return bucket.succeeded + bucket.failed + bucket.other;
	}

	/** A bar's height in percent of the tallest one. */
	protected share(value: number | null, most: number): number {
		return most > 0 ? ((value ?? 0) / most) * 100 : 0;
	}
}
