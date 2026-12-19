import { ChangeDetectorRef, ElementRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NbThemeService } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import { IReportDayData, ReportGroupFilterEnum, TimeLogType } from '@gauzy/contracts';
import {
	formatHours,
	ITimeActivityChartDay,
	ITimeActivityDaySeconds,
	secondsByDay,
	TimeActivityChartComponent
} from './time-activity-chart.component';

const day = (date: string, tracked: number, manual = 0, idle = 0, resumed = 0): ITimeActivityChartDay => ({
	date,
	value: {
		[TimeLogType.TRACKED]: tracked,
		[TimeLogType.MANUAL]: manual,
		[TimeLogType.IDLE]: idle,
		[TimeLogType.RESUMED]: resumed
	}
});

/** 7h 32m 50s: the API rounds it to 7.5 hours. */
const DAY_7H32M50S = 7 * 3600 + 32 * 60 + 50;

/** The `YYYY-MM-DD` of the n-th day of November 2026. */
const november = (n: number) => `2026-11-${String(n).padStart(2, '0')}`;

describe('TimeActivityChartComponent', () => {
	const build = (
		days: ITimeActivityChartDay[],
		daySeconds: ITimeActivityDaySeconds | null,
		standardWorkHours = 8
	) => {
		TestBed.configureTestingModule({
			providers: [
				{
					provide: TranslateService,
					useValue: { instant: (key: string) => key, getCurrentLang: () => 'en', onLangChange: new Subject() }
				},
				{ provide: NbThemeService, useValue: { onThemeChange: () => new Subject() } },
				{ provide: ElementRef, useValue: new ElementRef(document.createElement('div')) },
				{ provide: ChangeDetectorRef, useValue: { markForCheck: jest.fn() } }
			]
		});
		const component = TestBed.runInInjectionContext(() => new TimeActivityChartComponent());
		component.days = days;
		component.daySeconds = daySeconds;
		component.standardWorkHours = standardWorkHours;
		component.ngOnChanges();
		return component;
	};

	/** The tooltip's footer for the day at this index. */
	const footer = (component: TimeActivityChartComponent, dataIndex: number): string => {
		const callback = component.options?.plugins?.tooltip?.callbacks?.footer;
		if (typeof callback !== 'function') {
			throw new Error('The chart has no tooltip footer');
		}
		return (callback as unknown as (items: unknown[]) => string)([{ dataIndex }]);
	};

	afterEach(() => {
		TestBed.resetTestingModule();
		localStorage.clear();
	});

	it('writes hours as hours and minutes', () => {
		expect(formatHours(7.5)).toBe('7h 30m');
		expect(formatHours(8)).toBe('8h');
		expect(formatHours(0.25)).toBe('15m');
		expect(formatHours(0)).toBe('0m');
	});

	it('adds up the figures from the exact seconds, never from the values the API rounded to 0.1 hour', () => {
		// 20 days of 7h 32m 50s arrive as 7.5 each: 150h by the chart's values, 150h 56m 40s logged
		const dates = Array.from({ length: 20 }, (_, index) => november(index + 2));
		const component = build(
			dates.map((date) => day(date, 7.5)),
			Object.fromEntries(dates.map((date) => [date, DAY_7H32M50S]))
		);

		expect(component.figuresShown).toBe(true);
		expect(component.daysWorked).toBe(20);
		expect(component.dailyAverage).toBe(DAY_7H32M50S / 3600);
		expect(formatHours(component.dailyAverage)).toBe('7h 33m');
		expect(component.busiest).toEqual({ date: '2026-11-02', hours: DAY_7H32M50S / 3600 });
		expect(component.daysOver).toBe(0);
		// The day's total in the tooltip is exact too
		expect(footer(component, 0)).toBe('7h 33m   REPORT_PAGE.TIME_ACTIVITY.CHART.TOTAL');
		// The legend names the series and filters them; no total per series, which the rows cannot give exactly
		expect(component.legend.map((item) => Object.keys(item).sort())).toEqual(
			Array(4).fill(['color', 'label', 'type'])
		);
	});

	it('counts a day of a 2-minute entry, which the API rounds to 0, as worked, and never calls the range empty', () => {
		const component = build([day('2026-11-02', 0), day('2026-11-03', 0), day('2026-11-04', 0)], {
			'2026-11-02': 120,
			'2026-11-04': 120
		});

		expect(component.isEmpty).toBe(false);
		expect(component.daysWorked).toBe(2);
		expect(component.dailyAverage).toBe(120 / 3600);
		expect(component.busiest).toEqual({ date: '2026-11-02', hours: 120 / 3600 });
		expect(footer(component, 0)).toBe('2m   REPORT_PAGE.TIME_ACTIVITY.CHART.TOTAL');
	});

	it('counts the daily average over the days worked and the busiest day across the types', () => {
		const component = build(
			[day('2026-11-02', 6, 1, 0.5), day('2026-11-03', 0), day('2026-11-04', 9, 0, 0, 0.5), day('2026-11-05', 4)],
			{ '2026-11-02': 27000, '2026-11-04': 34200, '2026-11-05': 14400 }
		);

		expect(component.daysWorked).toBe(3);
		expect(component.dailyAverage).toBe(7);
		expect(component.busiest).toEqual({ date: '2026-11-04', hours: 9.5 });
		expect(component.daysOver).toBe(1);
	});

	it('counts a day over the standard hours only when it is longer, to the second', () => {
		const component = build(
			[day('2026-11-02', 7.5), day('2026-11-03', 7.5)],
			{ '2026-11-02': 27000, '2026-11-03': 27001 },
			7.5
		);
		expect(component.daysOver).toBe(1);
	});

	it('shows no figures until the exact seconds are in', () => {
		const component = build([day('2026-11-02', 7.5)], null);

		expect(component.figuresShown).toBe(false);
		expect(component.daysWorked).toBe(0);
		expect(component.busiest).toBeNull();
		expect(component.isEmpty).toBe(false);
		expect(footer(component, 0)).toBe('');

		component.daySeconds = { '2026-11-02': DAY_7H32M50S };
		component.ngOnChanges();
		expect(component.figuresShown).toBe(true);
		expect(component.busiest).toEqual({ date: '2026-11-02', hours: DAY_7H32M50S / 3600 });
	});

	it('has nothing to show for a range without time', () => {
		const component = build([day('2026-11-02', 0), day('2026-11-03', 0)], {});
		expect(component.isEmpty).toBe(true);
		expect(component.busiest).toBeNull();
		expect(component.daysWorked).toBe(0);
	});

	it('stacks one series per type, the day’s top segment alone rounded', () => {
		const component = build([day('2026-11-02', 6, 1), day('2026-11-03', 3)], null);
		const [tracked, manual] = component.data.datasets;
		expect(tracked.data).toEqual([6, 3]);
		expect(manual.data).toEqual([1, 0]);

		const radius = tracked.borderRadius as (context: unknown) => unknown;
		// On the first day manual is on top of tracked; on the second, tracked is the top
		expect(radius({ dataIndex: 0, datasetIndex: 0 })).toBe(0);
		expect(radius({ dataIndex: 1, datasetIndex: 0 })).toEqual({
			topLeft: 4,
			topRight: 4,
			bottomLeft: 0,
			bottomRight: 0
		});
	});

	it('switches to the earlier lines, drawn as before, and remembers the choice', () => {
		const component = build([day('2026-11-02', 6, 1)], null);
		expect(component.view).toBe('columns');

		component.setView('lines');
		expect(component.view).toBe('lines');
		expect(component.lineData.labels).toEqual(['2026-11-02']);
		expect(component.lineData.datasets.map((dataset) => [dataset.label, dataset.data])).toEqual([
			[TimeLogType.MANUAL, [1]],
			[TimeLogType.TRACKED, [6]],
			[TimeLogType.IDLE, [0]],
			[TimeLogType.RESUMED, [0]]
		]);

		// The header's legend, in the order the lines are drawn
		expect(component.shownLegend.map(({ type, label }) => [type, label])).toEqual([
			[TimeLogType.MANUAL, 'REPORT_PAGE.TIME_LIMIT.DETAILS.MANUAL'],
			[TimeLogType.TRACKED, 'REPORT_PAGE.TIME_LIMIT.DETAILS.TRACKED'],
			[TimeLogType.IDLE, 'REPORT_PAGE.TIME_LIMIT.DETAILS.IDLE'],
			[TimeLogType.RESUMED, 'REPORT_PAGE.TIME_LIMIT.DETAILS.RESUMED']
		]);

		// A later visit opens on the lines
		TestBed.resetTestingModule();
		expect(build([], null).view).toBe('lines');
	});

	it('filters a type out of the chart from the legend, its figures not shown meanwhile, never the last type', () => {
		const component = build([day('2026-11-02', 6, 3), day('2026-11-03', 2, 8)], {
			'2026-11-02': 32400,
			'2026-11-03': 36000
		});
		expect(component.busiest).toEqual({ date: '2026-11-03', hours: 10 });

		component.toggleType(TimeLogType.MANUAL);
		expect(component.isHidden(TimeLogType.MANUAL)).toBe(true);
		expect(component.data.datasets[1].hidden).toBe(true);
		// The rows do not say how their time was logged: no figure can leave manual time out exactly
		expect(component.figuresShown).toBe(false);
		expect(component.busiest).toBeNull();
		expect(component.daysWorked).toBe(0);
		expect(footer(component, 0)).toBe('');
		// The lines view follows the same filter
		expect(component.lineData.datasets[0]).toMatchObject({ label: TimeLogType.MANUAL, hidden: true });

		component.toggleType(TimeLogType.IDLE);
		component.toggleType(TimeLogType.RESUMED);
		// Tracked is the last type shown: it stays
		component.toggleType(TimeLogType.TRACKED);
		expect(component.isHidden(TimeLogType.TRACKED)).toBe(false);

		component.toggleType(TimeLogType.MANUAL);
		component.toggleType(TimeLogType.IDLE);
		component.toggleType(TimeLogType.RESUMED);
		expect(component.figuresShown).toBe(true);
		expect(component.busiest).toEqual({ date: '2026-11-03', hours: 10 });
	});

	describe('secondsByDay', () => {
		const entry = (duration: number) => ({ task: null, description: '', duration });

		it('adds up the entries of each day, in the date grouping', () => {
			const logs = [
				{
					date: '2026-11-02',
					logs: [
						{
							project: null,
							employeeLogs: [{ employee: { id: 'e-1' }, tasks: [entry(27000), entry(170)] }]
						},
						{ project: { id: 'p-1' }, employeeLogs: [{ employee: { id: 'e-2' }, tasks: [entry(120)] }] }
					]
				},
				{
					date: '2026-11-03',
					logs: [{ project: null, employeeLogs: [{ employee: { id: 'e-1' }, tasks: [entry(60)] }] }]
				}
			] as unknown as IReportDayData[];

			expect(secondsByDay(logs, ReportGroupFilterEnum.date)).toEqual({ '2026-11-02': 27290, '2026-11-03': 60 });
		});

		it('adds up a day across employees, in the employee grouping', () => {
			const logs = [
				{ employee: { id: 'e-1' }, logs: [{ date: '2026-11-02', projectLogs: [{ tasks: [entry(27170)] }] }] },
				{ employee: { id: 'e-2' }, logs: [{ date: '2026-11-02', projectLogs: [{ tasks: [entry(120)] }] }] }
			] as unknown as IReportDayData[];

			expect(secondsByDay(logs, ReportGroupFilterEnum.employee)).toEqual({ '2026-11-02': 27290 });
		});

		it('has no day without rows', () => {
			expect(secondsByDay([], ReportGroupFilterEnum.date)).toEqual({});
			expect(secondsByDay(null, undefined)).toEqual({});
		});
	});
});
