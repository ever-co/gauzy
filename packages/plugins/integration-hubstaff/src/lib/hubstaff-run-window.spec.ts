import { BadRequestException } from '@nestjs/common';
import { HubstaffSyncMode } from '@gauzy/contracts';
import { HUBSTAFF_RUN_MAX_DAYS, HubstaffRunWindowState, planRunWindow, runEndOf } from './hubstaff-run-window';

const NOW = Date.parse('2026-12-20T15:00:00Z');
const at = (iso: string) => new Date(iso);
const changes = (state: Partial<HubstaffRunWindowState> = {}): HubstaffRunWindowState => ({
	syncMode: HubstaffSyncMode.CHANGES,
	updateMarginHours: 48,
	fullRunEveryDays: 7,
	timeWatermark: at('2026-12-19T10:00:00Z'),
	lastFullRunAt: at('2026-12-16T10:00:00Z'),
	...state
});

describe('planRunWindow', () => {
	it('reads the days asked, every project, in "everything in the range"', () => {
		const state = changes({ syncMode: HubstaffSyncMode.RANGE });

		expect(planRunWindow(state, { start: '2026-12-01', end: '2026-12-07' }, NOW)).toEqual({
			start: '2026-12-01',
			end: '2026-12-07',
			full: true
		});
		expect(() => planRunWindow(state, {}, NOW)).toThrow(BadRequestException);
		expect(() => planRunWindow(changes({ syncMode: undefined as never }), {}, NOW)).toThrow(BadRequestException);
	});

	it('reads the changes from the end of the last run less the margin, up to today', () => {
		expect(planRunWindow(changes(), {}, NOW)).toEqual({ start: '2026-12-17', end: '2026-12-20', full: false });
		expect(planRunWindow(changes({ updateMarginHours: 1 }), {}, NOW)).toEqual({
			start: '2026-12-19',
			end: '2026-12-20',
			full: false
		});
		// A watermark ahead of the clock (a server whose clock was ahead) reads today
		expect(
			planRunWindow(changes({ timeWatermark: at('2026-12-25T00:00:00Z'), updateMarginHours: 0 }), {}, NOW)
		).toEqual({ start: '2026-12-20', end: '2026-12-20', full: false });
	});

	it('turns full once the last full run is as old as the interval, reading from it less the margin', () => {
		const state = changes({ lastFullRunAt: at('2026-12-13T15:00:00Z') });

		expect(planRunWindow(state, {}, NOW)).toEqual({ start: '2026-12-11', end: '2026-12-20', full: true });
		expect(planRunWindow({ ...state, fullRunEveryDays: 8 }, {}, NOW).full).toBe(false);
	});

	it('runs full when asked, whatever the mode', () => {
		expect(planRunWindow(changes(), { full: true }, NOW)).toEqual({
			start: '2026-12-14',
			end: '2026-12-20',
			full: true
		});
		expect(planRunWindow(changes(), { start: '2026-12-01', end: '2026-12-02', full: true }, NOW)).toEqual({
			start: '2026-12-01',
			end: '2026-12-02',
			full: true
		});
	});

	it('runs the first run of a connection full, over the days it is given, and needs them', () => {
		const first = changes({ timeWatermark: null, lastFullRunAt: null });

		expect(planRunWindow(first, { start: '2026-12-01', end: '2026-12-20' }, NOW)).toEqual({
			start: '2026-12-01',
			end: '2026-12-20',
			full: true
		});
		expect(() => planRunWindow(first, {}, NOW)).toThrow(BadRequestException);
		// A run of the whole range ended, never a full one: full, from the end of that run
		expect(planRunWindow(changes({ lastFullRunAt: null }), {}, NOW)).toEqual({
			start: '2026-12-17',
			end: '2026-12-20',
			full: true
		});
	});

	it(`reads at most ${HUBSTAFF_RUN_MAX_DAYS} days back after a long pause`, () => {
		const window = planRunWindow(changes({ timeWatermark: at('2026-01-01T00:00:00Z') }), {}, NOW);

		expect(window.end).toBe('2026-12-20');
		expect((Date.parse(window.end) - Date.parse(window.start)) / 86_400_000 + 1).toBe(HUBSTAFF_RUN_MAX_DAYS);
	});
});

describe('runEndOf', () => {
	const started = Date.parse('2026-12-20T15:00:00Z');

	it('ends a run that read up to the day it started at its start, and a full one is the last full run', () => {
		expect(runEndOf({ start: '2026-12-17', end: '2026-12-20', full: false }, started)).toEqual({
			watermark: new Date(started)
		});
		expect(runEndOf({ start: '2026-12-11', end: '2026-12-20', full: true }, started)).toEqual({
			watermark: new Date(started),
			fullRunAt: new Date(started)
		});
	});

	it('ends a run of past days at the end of its last day, and never makes it the last full run', () => {
		expect(runEndOf({ start: '2026-11-01', end: '2026-11-30', full: true }, started)).toEqual({
			watermark: new Date('2026-12-01T00:00:00Z')
		});
	});
});
