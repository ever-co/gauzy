import { BadRequestException } from '@nestjs/common';
import { HubstaffSyncMode } from '@gauzy/contracts';
import {
	HUBSTAFF_RUN_MAX_DAYS,
	HubstaffRunWindowState,
	newProjectsSince,
	planRunWindow,
	progressOf,
	runEndOf
} from './hubstaff-run-window';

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

	it(`catches up after a long pause ${HUBSTAFF_RUN_MAX_DAYS} days at a time, from the end of the last run`, () => {
		const window = planRunWindow(changes({ timeWatermark: at('2026-01-01T00:00:00Z') }), {}, NOW);

		expect(window).toEqual({ start: '2025-12-30', end: '2026-03-31', full: false });
		expect((Date.parse(window.end) - Date.parse(window.start)) / 86_400_000 + 1).toBe(HUBSTAFF_RUN_MAX_DAYS);
	});

	it.each([
		// Caught up, a run of changes reads from where the last one stopped, less the margin
		['a run of changes', at('2026-12-16T10:00:00Z'), '2026-09-26..2026-12-20'],
		// Caught up, a full run reads as far back as a run may
		['a full run', at('2026-01-01T00:00:00Z'), '2026-09-20..2026-12-20']
	])('moves the progress on with each run after a long pause, no day unread: %s', (_, lastFullRunAt, last) => {
		let state = changes({ timeWatermark: at('2026-01-01T00:00:00Z'), lastFullRunAt, hubstaffOrganizationId: '7' });
		const runs: string[] = [];
		for (let run = 0; run < 10 && runs[runs.length - 1]?.endsWith('2026-12-20') !== true; run++) {
			const window = planRunWindow(state, { hubstaffOrganizationId: '7' }, NOW);
			// Each run starts no later than where the last one stopped
			const stopped = new Date(state.timeWatermark as Date).getTime();
			expect(Date.parse(`${window.start}T00:00:00Z`)).toBeLessThanOrEqual(stopped);
			const end = runEndOf(window, NOW, '7', state);
			expect(end).toBeDefined();
			state = { ...state, timeWatermark: end!.watermark, lastFullRunAt: end!.fullRunAt ?? state.lastFullRunAt };
			runs.push(`${window.start}..${window.end}`);
		}

		expect(runs.slice(0, 4)).toEqual([
			'2025-12-30..2026-03-31',
			'2026-03-30..2026-06-29',
			'2026-06-28..2026-09-27',
			last
		]);
		expect(state.timeWatermark).toEqual(new Date(NOW));
		// Caught up, a full run that read up to its start is the last full run
		const wasFull = lastFullRunAt.getTime() < Date.parse('2026-12-01');
		expect(state.lastFullRunAt).toEqual(wasFull ? new Date(NOW) : lastFullRunAt);
	});
});

describe('planRunWindow: one Hubstaff organization among others', () => {
	it("does not continue another Hubstaff organization's progress: that one's first run needs its days", () => {
		const state = changes({ hubstaffOrganizationId: '7' });

		expect(planRunWindow(state, { hubstaffOrganizationId: '7' }, NOW)).toEqual(
			expect.objectContaining({ start: '2026-12-17', full: false })
		);
		expect(() => planRunWindow(state, { hubstaffOrganizationId: '8' }, NOW)).toThrow(BadRequestException);
		expect(
			planRunWindow(state, { hubstaffOrganizationId: '8', start: '2026-12-01', end: '2026-12-20' }, NOW)
		).toEqual({ start: '2026-12-01', end: '2026-12-20', full: true });
		expect(progressOf(state, '8')).toEqual({});
	});
});

describe('runEndOf', () => {
	const started = Date.parse('2026-12-20T15:00:00Z');
	const state = changes({ hubstaffOrganizationId: '7' });

	it('ends a run that read up to the day it started at its start, and a full one is the last full run', () => {
		expect(runEndOf({ start: '2026-12-17', end: '2026-12-20', full: false }, started, '7', state)).toEqual({
			watermark: new Date(started),
			hubstaffOrganizationId: '7'
		});
		expect(runEndOf({ start: '2026-12-11', end: '2026-12-20', full: true }, started, '7', state)).toEqual({
			watermark: new Date(started),
			fullRunAt: new Date(started),
			hubstaffOrganizationId: '7'
		});
	});

	it('ends a run of past days at the end of its last day, and never makes it the last full run', () => {
		expect(runEndOf({ start: '2026-11-01', end: '2026-11-30', full: true }, started, '7', state)).toEqual({
			watermark: new Date('2026-12-01T00:00:00Z'),
			hubstaffOrganizationId: '7'
		});
	});

	it('leaves nothing for days that would carry the progress over days nobody read', () => {
		// Days after the progress (2026-12-19 10:00): a run of changes would not read the 19th
		expect(runEndOf({ start: '2026-12-20', end: '2026-12-20', full: false }, started, '7', state)).toBeUndefined();
		// Days ahead of the run's start, for a connection with no progress too
		const none = changes({ timeWatermark: null, lastFullRunAt: null, hubstaffOrganizationId: null });
		expect(runEndOf({ start: '2026-12-21', end: '2026-12-31', full: true }, started, '7', none)).toBeUndefined();
		// The first run of a connection, from any day
		expect(runEndOf({ start: '2026-12-10', end: '2026-12-20', full: true }, started, '7', none)).toEqual(
			expect.objectContaining({ watermark: new Date(started), hubstaffOrganizationId: '7' })
		);
	});

	it("replaces another Hubstaff organization's progress, from any day", () => {
		expect(runEndOf({ start: '2026-12-20', end: '2026-12-20', full: true }, started, '8', state)).toEqual({
			watermark: new Date(started),
			fullRunAt: new Date(started),
			hubstaffOrganizationId: '8'
		});
	});
});

describe('newProjectsSince', () => {
	it('counts a project as new from the first day read, or from the end of the progress if earlier', () => {
		expect(newProjectsSince({ start: '2026-12-17' }, { watermark: Date.parse('2026-12-19T10:00:00Z') })).toEqual(
			new Date('2026-12-17T00:00:00Z')
		);
		expect(newProjectsSince({ start: '2026-12-17' }, { watermark: Date.parse('2026-12-10T10:00:00Z') })).toEqual(
			new Date('2026-12-10T10:00:00Z')
		);
		expect(newProjectsSince({ start: '2026-12-17' }, {})).toEqual(new Date('2026-12-17T00:00:00Z'));
	});
});
