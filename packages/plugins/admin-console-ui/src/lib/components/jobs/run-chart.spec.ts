import { JobExecutionStatus } from '@gauzy/contracts';
import { run } from '../../testing/console-fixtures';
import { runChartOf, runChartStart } from './run-chart';

const NOW = new Date(2026, 11, 20, 15, 30);
const at = (day: number, hour = 6, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString();

describe('runChartOf', () => {
	it('counts the attempts of the last 14 days by day, today included, with the mean of those that ended', () => {
		const runs = [
			run({ id: '1', startedAt: at(20), durationMs: 1_000 }),
			run({ id: '2', startedAt: at(20, 7), durationMs: 3_000, status: JobExecutionStatus.FAILED }),
			run({ id: '3', startedAt: at(20, 8), durationMs: null, status: JobExecutionStatus.RUNNING }),
			run({ id: '4', startedAt: at(7), durationMs: 500 })
		];
		const chart = runChartOf(runs, runs.length, NOW);
		expect(chart.unit).toBe('day');
		expect(chart.partialSince).toBeNull();
		expect(chart.buckets).toHaveLength(14);
		expect(chart.buckets[0]).toEqual({
			start: runChartStart(NOW),
			succeeded: 1,
			failed: 0,
			other: 0,
			averageMs: 500
		});
		expect(chart.buckets[13]).toMatchObject({ succeeded: 1, failed: 1, other: 1, averageMs: 2_000 });
	});

	it('has 14 empty days for a job that did not run', () => {
		expect(runChartOf([], 0, NOW).buckets.map((one) => one.succeeded + one.failed + one.other)).toEqual(
			new Array(14).fill(0)
		);
	});

	it('leaves out the first day of a history that was not read whole', () => {
		const runs = [run({ id: '1', startedAt: at(20) }), run({ id: '2', startedAt: at(12, 9) })];
		const chart = runChartOf(runs, 900, NOW);
		expect(chart.unit).toBe('day');
		expect(chart.partialSince).toEqual(new Date(2026, 11, 13));
		expect(chart.buckets).toHaveLength(8);
		expect(chart.buckets[7].succeeded).toBe(1);
	});

	it('goes by hour for a job whose attempts read reach back less than four days', () => {
		const runs = [run({ id: '1', startedAt: at(20, 15, 5) }), run({ id: '2', startedAt: at(20, 9, 20) })];
		const chart = runChartOf(runs, 4_000, NOW);
		expect(chart.unit).toBe('hour');
		expect(chart.partialSince).toEqual(new Date(2026, 11, 20, 10));
		expect(chart.buckets.map((one) => one.start.getHours())).toEqual([10, 11, 12, 13, 14, 15]);
		expect(chart.buckets[5].succeeded).toBe(1);
	});

	it('goes by hour, and leaves nothing out, for a job that did all of it in one hour and then stopped', () => {
		const runs = [run({ id: '1', startedAt: at(15, 9, 40) }), run({ id: '2', startedAt: at(15, 9, 10) })];
		const chart = runChartOf(runs, 4_000, NOW);
		expect(chart.unit).toBe('hour');
		expect(chart.partialSince).toEqual(new Date(2026, 11, 15, 9, 10));
		expect(chart.buckets[0]).toMatchObject({ start: new Date(2026, 11, 15, 9), succeeded: 2 });
	});

	it.each([
		['forward', 30, 0],
		['back', 0, 30]
	])('counts every run where the clock moved %s by half an hour between them', (_name, before, after) => {
		// Only the minutes differ in such a zone, and the hours of the chart are worked out from them.
		const movedAt = new Date(2026, 11, 20, 12).getTime();
		const minutes = jest.spyOn(Date.prototype, 'getMinutes').mockImplementation(function (this: Date) {
			const shift = this.getTime() < movedAt ? before : after;
			return (Math.floor(this.getTime() / 60_000) + shift) % 60;
		});
		const late = Array.from({ length: 9 }, (_, index) => run({ id: `late-${index}`, startedAt: at(20, 13, 15) }));
		const chart = runChartOf([...late, run({ id: 'early', startedAt: at(20, 9, 15) })], 900, NOW);
		minutes.mockRestore();
		expect(chart.unit).toBe('hour');
		expect(chart.buckets.map((one) => one.succeeded).filter(Boolean)).toEqual([9]);
		expect(chart.buckets.at(-1)?.start.getTime()).toBeGreaterThan(NOW.getTime() - 60 * 60_000);
	});

	it('still has an hour to show when all the attempts read are of this hour', () => {
		const chart = runChartOf([run({ startedAt: at(20, 15, 10) })], 4_000, NOW);
		expect(chart.buckets).toHaveLength(1);
		expect(chart.partialSince).toEqual(new Date(2026, 11, 20, 15, 10));
	});
});
