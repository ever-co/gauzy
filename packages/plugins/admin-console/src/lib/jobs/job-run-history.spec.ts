import { failedRunsOf } from './job-run-history';

describe('failedRunsOf', () => {
	it('counts a run that failed on every attempt once', () => {
		// attempt 1 failed, retry 2 failed, retry 3 failed
		expect(failedRunsOf(3, 2)).toBe(1);
	});

	it('counts no failure for a run a retry saved', () => {
		// attempt 1 failed, retry 2 failed, retry 3 succeeded
		expect(failedRunsOf(2, 2)).toBe(0);
	});

	it('never answers below zero, when the period cuts a run in two', () => {
		expect(failedRunsOf(0, 1)).toBe(0);
	});
});
