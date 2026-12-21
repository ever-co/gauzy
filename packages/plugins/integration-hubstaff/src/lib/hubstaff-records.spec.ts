import { NotFoundException } from '@nestjs/common';
import { absentAsNull, HubstaffSingleFlight, roundedBudget } from './hubstaff-records';

describe('Hubstaff records', () => {
	describe('absentAsNull', () => {
		it('reads a miss as nothing there', () => {
			expect(absentAsNull(new NotFoundException())).toBeNull();
		});

		it('lets a failed lookup stop its step', () => {
			const lost = new Error('Connection terminated');
			expect(() => absentAsNull(lost)).toThrow(lost);
		});
	});

	describe('roundedBudget', () => {
		it('rounds a fractional amount to the nearest whole unit and keeps both values', () => {
			expect(roundedBudget(12.5)).toEqual({ stored: 13, rounded: { given: 12.5, stored: 13 } });
			expect(roundedBudget('99.4')).toEqual({ stored: 99, rounded: { given: 99.4, stored: 99 } });
		});

		it('stores a whole amount as it is, with nothing to list', () => {
			expect(roundedBudget(40)).toEqual({ stored: 40 });
			expect(roundedBudget(0)).toEqual({ stored: 0 });
		});

		it('gives nothing for no amount', () => {
			expect(roundedBudget(undefined)).toBeUndefined();
			expect(roundedBudget(null)).toBeUndefined();
			expect(roundedBudget('')).toBeUndefined();
			expect(roundedBudget('many')).toBeUndefined();
		});

		it('gives nothing for what is not a number, rather than a budget of 0', () => {
			expect(roundedBudget('  ')).toBeUndefined();
			expect(roundedBudget([])).toBeUndefined();
			expect(roundedBudget(false)).toBeUndefined();
			expect(roundedBudget({})).toBeUndefined();
		});
	});

	describe('HubstaffSingleFlight', () => {
		it('runs the work for a key once while it is in hand, and answers every caller', async () => {
			const flight = new HubstaffSingleFlight<string>();
			let release: (value: string) => void;
			const work = jest.fn(() => new Promise<string>((resolve) => (release = resolve)));

			const first = flight.run('user-7', work);
			const second = flight.run('user-7', work);
			release('employee-1');

			await expect(Promise.all([first, second])).resolves.toEqual(['employee-1', 'employee-1']);
			expect(work).toHaveBeenCalledTimes(1);
			expect(flight.size).toBe(0);
		});

		it('runs the work again once the earlier run is over, also after a failure', async () => {
			const flight = new HubstaffSingleFlight<string>();

			await expect(flight.run('user-7', async () => Promise.reject(new Error('lost')))).rejects.toThrow('lost');
			await expect(flight.run('user-7', async () => 'employee-1')).resolves.toBe('employee-1');
			expect(flight.size).toBe(0);
		});

		it('answers every caller of a failed run with its failure, and runs the work again on the next call', async () => {
			const flight = new HubstaffSingleFlight<string>();
			let fail: (error: Error) => void;
			const work = jest.fn(() => new Promise<string>((_, reject) => (fail = reject)));

			const first = flight.run('user-7', work);
			const second = flight.run('user-7', work);
			fail(new Error('lost'));

			await expect(first).rejects.toThrow('lost');
			await expect(second).rejects.toThrow('lost');
			expect(work).toHaveBeenCalledTimes(1);
			expect(flight.size).toBe(0);
			await expect(flight.run('user-7', async () => 'employee-1')).resolves.toBe('employee-1');
		});

		it('holds the key before the work starts, and answers a work that throws at once with its failure', async () => {
			const flight = new HubstaffSingleFlight<string>();
			const sizeAtStart: number[] = [];

			const failed = flight.run('user-7', () => {
				sizeAtStart.push(flight.size);
				throw new Error('refused');
			});

			expect(sizeAtStart).toEqual([1]);
			await expect(failed).rejects.toThrow('refused');
			expect(flight.size).toBe(0);
		});

		it('runs different keys side by side', async () => {
			const flight = new HubstaffSingleFlight<string>();
			const release: Record<string, (value: string) => void> = {};
			const started: string[] = [];
			const work = (key: string) => () =>
				new Promise<string>((resolve) => {
					started.push(key);
					release[key] = resolve;
				});

			const a = flight.run('a', work('a'));
			const b = flight.run('b', work('b'));

			// Both are under way before either ends
			expect(started).toEqual(['a', 'b']);
			expect(flight.size).toBe(2);
			release.b('from b');
			release.a('from a');
			await expect(Promise.all([a, b])).resolves.toEqual(['from a', 'from b']);
			expect(flight.size).toBe(0);
		});
	});
});
