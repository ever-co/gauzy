import { isWorkerLost, WORKER_LOST_AFTER_MS } from './worker-liveness';

const LAST_SEEN = new Date('2026-11-30T09:00:00.000Z');

function after(ms: number): Date {
	return new Date(LAST_SEEN.getTime() + ms);
}

describe('isWorkerLost', () => {
	it('reads a process lost after two minutes without a report', () => {
		expect(WORKER_LOST_AFTER_MS).toBe(120_000);
	});

	it('keeps a process live while it reports every 30 seconds, a late report included', () => {
		expect(isWorkerLost(LAST_SEEN, after(0))).toBe(false);
		expect(isWorkerLost(LAST_SEEN, after(30_000))).toBe(false);
		expect(isWorkerLost(LAST_SEEN, after(90_000))).toBe(false);
	});

	it('keeps a process live one millisecond short of two minutes of silence', () => {
		expect(isWorkerLost(LAST_SEEN, after(119_999))).toBe(false);
	});

	it('reads a process silent for exactly two minutes as lost, and longer ones too', () => {
		expect(isWorkerLost(LAST_SEEN, after(120_000))).toBe(true);
		expect(isWorkerLost(LAST_SEEN, after(24 * 60 * 60_000))).toBe(true);
	});

	it('reads the instant the database hands back as text as the same instant', () => {
		const stored = LAST_SEEN.toISOString() as unknown as Date;

		expect(isWorkerLost(stored, after(119_999))).toBe(false);
		expect(isWorkerLost(stored, after(120_000))).toBe(true);
	});
});
