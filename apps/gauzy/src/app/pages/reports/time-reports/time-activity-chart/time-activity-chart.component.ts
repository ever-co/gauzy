import {
	ChangeDetectionStrategy,
	ChangeDetectorRef,
	Component,
	ElementRef,
	inject,
	Input,
	OnChanges,
	OnInit
} from '@angular/core';
import { NbThemeService } from '@nebular/theme';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import { TranslateService } from '@ngx-translate/core';
import { Chart, ChartConfiguration, ChartData, Plugin, ScriptableContext, TooltipItem } from 'chart.js';
import AnnotationPlugin from 'chartjs-plugin-annotation';
import moment from 'moment';
import { merge } from 'rxjs';
import { tap } from 'rxjs/operators';
import { TimeLogType } from '@gauzy/contracts';
import { DEFAULT_STANDARD_WORK_HOURS_PER_DAY } from '@gauzy/constants';
import { ChartUtil, IChartData } from '@gauzy/ui-core/shared';

/** How the chart draws the days: stacked columns, or the report's earlier lines. */
export type TimeActivityChartView = 'columns' | 'lines';

/** Where the browser keeps the view last chosen. */
const VIEW_STORAGE_KEY = 'gauzy.reports.time-activity.chart-view';

/** One day of the chart: the hours logged that day, by the way they were logged. */
export interface ITimeActivityChartDay {
	/** `YYYY-MM-DD`. */
	date: string;
	value: Partial<Record<TimeLogType, number>>;
}

/** A series of the chart: a way time is logged, its label, and the theme colour it is drawn in. */
interface ISeries {
	type: TimeLogType;
	label: string;
	/** The CSS custom property of its colour: the same as the details dialog's. */
	color: string;
}

/**
 * The series, bottom of the stack first. The order and colours are the theme's validated chart palette (blue,
 * fuchsia, amber, emerald), which keeps every neighbour apart; the legend names each in text beside its swatch and
 * a surface gap separates the segments, which that palette asks for.
 */
const SERIES: ISeries[] = [
	{ type: TimeLogType.TRACKED, label: 'REPORT_PAGE.TIME_LIMIT.DETAILS.TRACKED', color: '--gauzy-chart-profit' },
	{ type: TimeLogType.MANUAL, label: 'REPORT_PAGE.TIME_LIMIT.DETAILS.MANUAL', color: '--gauzy-chart-bonus' },
	{ type: TimeLogType.IDLE, label: 'REPORT_PAGE.TIME_LIMIT.DETAILS.IDLE', color: '--gauzy-chart-expenses' },
	{ type: TimeLogType.RESUMED, label: 'REPORT_PAGE.TIME_LIMIT.DETAILS.RESUMED', color: '--gauzy-chart-revenue' }
];

/** Hours as `7h 30m`. */
export function formatHours(hours: number): string {
	const minutes = Math.round((Number(hours) || 0) * 60);
	const h = Math.floor(minutes / 60);
	const m = minutes % 60;
	return h && m ? `${h}h ${m}m` : h ? `${h}h` : `${m}m`;
}

/**
 * The Time & Activity report's chart: the hours logged each day, stacked by the way they were logged (tracked,
 * manual, idle, resumed), against the organization's standard work hours. Its header names the series with their
 * totals for the range, and gives the daily average, the busiest day, the days worked and the days over the
 * standard hours. Every day's figures are in its tooltip, and the time entries in the table under the chart.
 */
@UntilDestroy({ checkProperties: true })
@Component({
	selector: 'ga-time-activity-chart',
	templateUrl: './time-activity-chart.component.html',
	styleUrls: ['./time-activity-chart.component.scss'],
	changeDetection: ChangeDetectionStrategy.OnPush,
	standalone: false
})
export class TimeActivityChartComponent implements OnInit, OnChanges {
	private readonly _translate = inject(TranslateService);
	private readonly _theme = inject(NbThemeService);
	private readonly _host = inject<ElementRef<HTMLElement>>(ElementRef);
	private readonly _cd = inject(ChangeDetectorRef);

	/** The days of the report's range, in order, each with its hours by type. */
	@Input() days: ITimeActivityChartDay[] | null = [];
	/** The report is being read again: the chart keeps its last figures, dimmed, until the new ones are in. */
	@Input() loading = false;
	/** The organization's standard work hours per day: the reference line. */
	@Input() standardWorkHours: number | null = DEFAULT_STANDARD_WORK_HOURS_PER_DAY;

	public data: ChartData<'bar'> = { labels: [], datasets: [] };
	public options: ChartConfiguration<'bar'>['options'] = {};
	public readonly plugins: Plugin<'bar'>[];

	/** Each series with its colour and its total for the range, for the legend. */
	public legend: { type: TimeLogType; label: string; color: string; total: number }[] = [];
	/** Each day's total hours. */
	private totals: number[] = [];

	public dailyAverage = 0;
	public daysWorked = 0;
	public daysOver = 0;
	public busiest: { date: string; hours: number } | null = null;

	/** How the days are drawn: as last chosen in this browser, columns otherwise. */
	public view: TimeActivityChartView = TimeActivityChartComponent.storedView();
	/** The days as the earlier line chart drew them, for the lines view. */
	public lineData: IChartData = { labels: [], datasets: [] };
	/** The lines view's legend: each line's type, colour and total, in the order the lines are drawn. */
	public lineLegend: { type: TimeLogType; label: string; color: string; total: number }[] = [];

	/** The legend of the view shown. */
	get shownLegend(): { type: TimeLogType; label: string; color: string; total: number }[] {
		return this.view === 'lines' ? this.lineLegend : this.legend;
	}

	/** The types the legend has filtered out of the chart and its figures. */
	public hiddenTypes = new Set<TimeLogType>();

	isHidden(type: TimeLogType): boolean {
		return this.hiddenTypes.has(type);
	}

	/**
	 * The legend as a filter: hides a type from the chart, in either view, and from the figures, or shows it again.
	 * The last type shown stays, so the chart is never left blank.
	 */
	toggleType(type: TimeLogType): void {
		if (!this.hiddenTypes.has(type) && this.hiddenTypes.size >= SERIES.length - 1) {
			return;
		}
		const hidden = new Set(this.hiddenTypes);
		if (hidden.has(type)) {
			hidden.delete(type);
		} else {
			hidden.add(type);
		}
		this.hiddenTypes = hidden;
		this.build();
	}

	/** Switches between the columns and the earlier lines, and remembers the choice in this browser. */
	setView(view: TimeActivityChartView): void {
		if (view === this.view) {
			return;
		}
		this.view = view;
		try {
			localStorage.setItem(VIEW_STORAGE_KEY, view);
		} catch {
			// Storage refused (private mode, quota): the choice holds for this visit only
		}
		this._cd.markForCheck();
	}

	private static storedView(): TimeActivityChartView {
		try {
			return localStorage.getItem(VIEW_STORAGE_KEY) === 'lines' ? 'lines' : 'columns';
		} catch {
			return 'columns';
		}
	}

	constructor() {
		Chart.register(AnnotationPlugin);
		this.plugins = [this.busiestLabel()];
	}

	ngOnInit(): void {
		// The theme's colours and the language's labels are read when the chart is built: build it again on a change
		merge(this._theme.onThemeChange(), this._translate.onLangChange)
			.pipe(
				// The new theme's custom properties apply once its class is on the page
				tap(() => setTimeout(() => this.build())),
				untilDestroyed(this)
			)
			.subscribe();
	}

	ngOnChanges(): void {
		this.build();
	}

	get standard(): number {
		return Number(this.standardWorkHours) || DEFAULT_STANDARD_WORK_HOURS_PER_DAY;
	}

	get isEmpty(): boolean {
		return !this.totals.some((total) => total > 0);
	}

	/** A day as the header names it. */
	dayLabel(date: string): string {
		return this.moment(date).format('ddd, ll');
	}

	formatHours(hours: number): string {
		return formatHours(hours);
	}

	// ── Building ────────────────────────────────────────────────────────────

	private build(): void {
		const days = this.days ?? [];
		const css = getComputedStyle(this._host.nativeElement);
		const read = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
		const colors = {
			surface: read('--gauzy-card-1', '#ffffff'),
			label: read('--gauzy-chart-label', '#616170'),
			grid: read('--gauzy-chart-grid', 'rgba(126, 126, 143, 0.16)'),
			text: read('--gauzy-text-color-1', '#1a1a1f'),
			border: read('--gauzy-border-default-color', 'rgba(126, 126, 143, 0.24)')
		};
		const t = (key: string, params?: Record<string, unknown>) => this._translate.instant(key, params);

		// Each series' hours day by day, read once and reused below
		const series = SERIES.map(({ type }) => days.map((day) => Number(day.value?.[type]) || 0));
		// Each day's total, of the types the legend leaves shown: the figures follow the filter
		const shown = SERIES.map((_, index) => index).filter((index) => !this.hiddenTypes.has(SERIES[index].type));
		this.totals = days.map((_, day) => shown.reduce((sum, index) => sum + series[index][day], 0));

		this.legend = SERIES.map(({ label, color }, index) => ({
			type: SERIES[index].type,
			label: t(label),
			color: read(color, '#3b82f6'),
			total: series[index].reduce((sum, value) => sum + value, 0)
		}));

		// The figures of the header
		const worked = this.totals.filter((total) => total > 0);
		this.daysWorked = worked.length;
		this.dailyAverage = worked.length ? worked.reduce((sum, total) => sum + total, 0) / worked.length : 0;
		// Compared to the minute, so a sum's float noise (6.9 + 0.2 + 0.2 + 0.2) never tips an exact day over
		const minutes = (hours: number) => Math.round(hours * 60);
		this.daysOver = this.totals.filter((total) => minutes(total) > minutes(this.standard)).length;
		const top = this.totals.reduce((best, total, index) => (total > (this.totals[best] ?? 0) ? index : best), -1);
		this.busiest = top >= 0 && this.totals[top] > 0 ? { date: days[top].date, hours: this.totals[top] } : null;

		// The top segment of each day's stack takes the rounded end; the others meet it square, a surface gap apart
		const topSeries = days.map((_, day) => {
			for (let index = SERIES.length - 1; index >= 0; index--) {
				if (!this.hiddenTypes.has(SERIES[index].type) && series[index][day] > 0) {
					return index;
				}
			}
			return -1;
		});
		const isTop = (context: ScriptableContext<'bar'>) => topSeries[context.dataIndex] === context.datasetIndex;

		const short = days.length <= 10;
		this.data = {
			labels: days.map((day) => this.moment(day.date).format(short ? 'ddd D' : 'MMM D')),
			datasets: SERIES.map(({ type }, index) => ({
				label: this.legend[index].label,
				data: series[index],
				hidden: this.hiddenTypes.has(type),
				backgroundColor: this.legend[index].color,
				hoverBackgroundColor: this.legend[index].color,
				borderColor: colors.surface,
				// The gap: a surface-coloured edge on top of every segment but the stack's last
				borderWidth: (context: ScriptableContext<'bar'>) => (isTop(context) ? 0 : { top: 2 }),
				borderSkipped: 'start',
				borderRadius: (context: ScriptableContext<'bar'>) =>
					isTop(context) ? { topLeft: 4, topRight: 4, bottomLeft: 0, bottomRight: 0 } : 0,
				maxBarThickness: 24,
				categoryPercentage: 0.7,
				barPercentage: 0.9,
				stack: 'time'
			}))
		};

		const font = { family: css.fontFamily || undefined, size: 11 };
		this.options = {
			responsive: true,
			maintainAspectRatio: false,
			animation: { duration: 250 },
			layout: { padding: { top: 20 } },
			interaction: { mode: 'index', intersect: false },
			plugins: {
				legend: { display: false },
				tooltip: {
					mode: 'index',
					intersect: false,
					backgroundColor: colors.surface,
					borderColor: colors.border,
					borderWidth: 1,
					cornerRadius: 6,
					padding: 10,
					titleColor: colors.text,
					bodyColor: colors.text,
					footerColor: colors.text,
					titleFont: { ...font, size: 12, weight: 'bold' },
					bodyFont: font,
					footerFont: { ...font, weight: 'bold' },
					usePointStyle: true,
					boxWidth: 12,
					boxHeight: 2,
					callbacks: {
						title: (items: TooltipItem<'bar'>[]) =>
							items.length ? this.moment(days[items[0].dataIndex]?.date).format('dddd, LL') : '',
						// The value leads, the series follows
						label: (item: TooltipItem<'bar'>) => `${formatHours(Number(item.raw))}   ${item.dataset.label}`,
						// Its colour as a short line, not a box
						labelPointStyle: () => ({ pointStyle: 'line', rotation: 0 }),
						labelColor: (item: TooltipItem<'bar'>) => ({
							borderColor: this.legend[item.datasetIndex]?.color,
							backgroundColor: this.legend[item.datasetIndex]?.color,
							borderWidth: 2
						}),
						footer: (items: TooltipItem<'bar'>[]) =>
							items.length
								? `${formatHours(this.totals[items[0].dataIndex] ?? 0)}   ${t(
										'REPORT_PAGE.TIME_ACTIVITY.CHART.TOTAL'
									)}`
								: ''
					}
				},
				annotation: {
					annotations: {
						standard: {
							type: 'line',
							yMin: this.standard,
							yMax: this.standard,
							borderColor: colors.label,
							borderWidth: 1,
							borderDash: [4, 4],
							label: {
								display: true,
								content: t('REPORT_PAGE.STANDARD_WORK_HOURS', { hours: this.standard }),
								position: 'end',
								yAdjust: -10,
								padding: 0,
								backgroundColor: 'transparent',
								color: colors.label,
								font
							}
						}
					}
				}
			},
			scales: {
				x: {
					stacked: true,
					grid: { display: false },
					border: { color: colors.grid },
					ticks: { color: colors.label, font, maxRotation: 0, autoSkip: true, autoSkipPadding: 12 }
				},
				y: {
					stacked: true,
					beginAtZero: true,
					// Room above the reference line for its label
					suggestedMax: Math.ceil(this.standard * 1.25),
					grid: { color: colors.grid },
					border: { display: false },
					ticks: {
						color: colors.label,
						font,
						maxTicksLimit: 6,
						callback: (value) => `${value}h`
					}
				}
			}
		};
		this.lineData = this.buildLines(days);
		this._cd.markForCheck();
	}

	/**
	 * The days as the report's earlier line chart drew them - a line per type, in its own colours and labels - so the
	 * lines view is that chart unchanged.
	 */
	private buildLines(days: ITimeActivityChartDay[]): IChartData {
		const common = {
			borderWidth: 2,
			pointRadius: 2,
			pointHoverRadius: 4,
			pointHoverBorderWidth: 4,
			tension: 0.4,
			fill: false
		};
		const line = (type: TimeLogType, color: string) => ({
			label: type,
			data: days.map((day) => Number(day.value?.[type]) || 0),
			hidden: this.hiddenTypes.has(type),
			borderColor: color,
			backgroundColor: ChartUtil.transparentize(color, 1),
			...common
		});
		const lines: [TimeLogType, string][] = [
			[TimeLogType.MANUAL, ChartUtil.CHART_COLORS.red],
			[TimeLogType.TRACKED, ChartUtil.CHART_COLORS.blue],
			[TimeLogType.IDLE, ChartUtil.CHART_COLORS.yellow],
			[TimeLogType.RESUMED, ChartUtil.CHART_COLORS.green]
		];
		// Its legend is the header's, as the columns have it: the chart's own is turned off
		this.lineLegend = lines.map(([type, color]) => ({
			type,
			label: this.legend.find((item) => item.type === type)?.label ?? type,
			color,
			total: this.legend.find((item) => item.type === type)?.total ?? 0
		}));
		return {
			labels: days.map((day) => day.date),
			datasets: lines.map(([type, color]) => line(type, color))
		};
	}

	/** Writes the busiest day's total on its column: the one figure the chart labels. */
	private busiestLabel(): Plugin<'bar'> {
		return {
			id: 'timeActivityBusiest',
			afterDatasetsDraw: (chart) => {
				const busiest = this.busiest;
				if (!busiest) {
					return;
				}
				const index = (this.days ?? []).findIndex((day) => day.date === busiest.date);
				// The highest segment of the day's stack: the label sits on it
				let top: { x: number; y: number } | null = null;
				for (let datasetIndex = 0; datasetIndex < chart.data.datasets.length; datasetIndex++) {
					const meta = chart.getDatasetMeta(datasetIndex);
					const bar = meta.hidden ? null : (meta.data[index] as unknown as { x: number; y: number });
					if (bar && Number(chart.data.datasets[datasetIndex].data[index]) > 0 && (!top || bar.y < top.y)) {
						top = { x: bar.x, y: bar.y };
					}
				}
				if (index < 0 || !top) {
					return;
				}
				const css = getComputedStyle(this._host.nativeElement);
				const { ctx } = chart;
				ctx.save();
				ctx.font = `600 11px ${css.fontFamily}`;
				ctx.fillStyle = css.getPropertyValue('--gauzy-text-color-1').trim() || '#1a1a1f';
				ctx.textAlign = 'center';
				ctx.textBaseline = 'bottom';
				ctx.fillText(formatHours(busiest.hours), top.x, top.y - 4);
				ctx.restore();
			}
		};
	}

	private moment(date: string): moment.Moment {
		return moment(date, 'YYYY-MM-DD').locale(this._translate.getCurrentLang() || 'en');
	}
}
