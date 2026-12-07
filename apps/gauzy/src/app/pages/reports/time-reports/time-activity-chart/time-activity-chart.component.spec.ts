import { ChangeDetectorRef, ElementRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NbThemeService } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import { TimeLogType } from '@gauzy/contracts';
import { formatHours, ITimeActivityChartDay, TimeActivityChartComponent } from './time-activity-chart.component';

const day = (date: string, tracked: number, manual = 0, idle = 0, resumed = 0): ITimeActivityChartDay => ({
	date,
	value: {
		[TimeLogType.TRACKED]: tracked,
		[TimeLogType.MANUAL]: manual,
		[TimeLogType.IDLE]: idle,
		[TimeLogType.RESUMED]: resumed
	}
});

describe('TimeActivityChartComponent', () => {
	const build = (days: ITimeActivityChartDay[], standardWorkHours = 8) => {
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
		component.standardWorkHours = standardWorkHours;
		component.ngOnChanges();
		return component;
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

	it('adds up the range: totals by type, the daily average over days worked, the busiest day and the days over', () => {
		const component = build([
			day('2026-11-02', 6, 1, 0.5),
			day('2026-11-03', 0),
			day('2026-11-04', 9, 0, 0, 0.5),
			day('2026-11-05', 4)
		]);

		expect(component.legend.map(({ type, total }) => [type, total])).toEqual([
			[TimeLogType.TRACKED, 19],
			[TimeLogType.MANUAL, 1],
			[TimeLogType.IDLE, 0.5],
			[TimeLogType.RESUMED, 0.5]
		]);
		expect(component.daysWorked).toBe(3);
		expect(component.dailyAverage).toBe(7);
		expect(component.busiest).toEqual({ date: '2026-11-04', hours: 9.5 });
		expect(component.daysOver).toBe(1);
		expect(component.isEmpty).toBe(false);
	});

	it('stacks one series per type, the day’s top segment alone rounded', () => {
		const component = build([day('2026-11-02', 6, 1), day('2026-11-03', 3)]);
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
		const component = build([day('2026-11-02', 6, 1)]);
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

		// The header's legend, in the order the lines are drawn, with their totals
		expect(component.shownLegend.map(({ label, total }) => [label, total])).toEqual([
			['REPORT_PAGE.TIME_LIMIT.DETAILS.MANUAL', 1],
			['REPORT_PAGE.TIME_LIMIT.DETAILS.TRACKED', 6],
			['REPORT_PAGE.TIME_LIMIT.DETAILS.IDLE', 0],
			['REPORT_PAGE.TIME_LIMIT.DETAILS.RESUMED', 0]
		]);

		// A later visit opens on the lines
		TestBed.resetTestingModule();
		expect(build([]).view).toBe('lines');
	});

	it('filters a type out of the chart and its figures from the legend, never the last one shown', () => {
		const component = build([day('2026-11-02', 6, 3), day('2026-11-03', 2, 8)]);
		expect(component.busiest).toEqual({ date: '2026-11-03', hours: 10 });

		component.toggleType(TimeLogType.MANUAL);
		expect(component.isHidden(TimeLogType.MANUAL)).toBe(true);
		expect(component.data.datasets[1].hidden).toBe(true);
		expect(component.busiest).toEqual({ date: '2026-11-02', hours: 6 });
		expect(component.dailyAverage).toBe(4);
		// The lines view follows the same filter
		expect(component.lineData.datasets[0]).toMatchObject({ label: TimeLogType.MANUAL, hidden: true });

		component.toggleType(TimeLogType.IDLE);
		component.toggleType(TimeLogType.RESUMED);
		// Tracked is the last type shown: it stays
		component.toggleType(TimeLogType.TRACKED);
		expect(component.isHidden(TimeLogType.TRACKED)).toBe(false);

		component.toggleType(TimeLogType.MANUAL);
		expect(component.isHidden(TimeLogType.MANUAL)).toBe(false);
		expect(component.busiest).toEqual({ date: '2026-11-03', hours: 10 });
	});

	it('counts a day over the standard hours only when it is longer, to the minute', () => {
		// 6.9 + 0.2 + 0.2 + 0.2 adds up to 7.500000000000001
		const component = build([day('2026-11-02', 6.9, 0.2, 0.2, 0.2), day('2026-11-03', 7.6)], 7.5);
		expect(component.daysOver).toBe(1);
	});

	it('has nothing to show for a range without time', () => {
		const component = build([day('2026-11-02', 0), day('2026-11-03', 0)]);
		expect(component.isEmpty).toBe(true);
		expect(component.busiest).toBeNull();
		expect(component.daysWorked).toBe(0);
	});
});
