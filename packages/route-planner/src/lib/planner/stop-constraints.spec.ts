import {
	LOAD_DECIMAL_PLACES,
	MAX_LOAD_AMOUNT,
	addExactLoads,
	addLoad,
	assertLoadAmounts,
	assertRouteTimes,
	assertServiceSeconds,
	assertTimeWindows,
	assertWholeAmount,
	assertWholeNumber,
	earliestServiceStart,
	exactExcesses,
	exactLoadOf,
	loadAmount,
	loadOfExact,
	overCapacity,
	secondsLate,
	serviceSecondsOf
} from './stop-constraints';

const T0 = 1_800_000_000;
const morning = { opensAt: T0, closesAt: T0 + 3_600 };
const afternoon = { opensAt: T0 + 14_400, closesAt: T0 + 18_000 };
const depot = { latitude: 0, longitude: 0 };

describe('earliestServiceStart', () => {
	it('starts on arrival when the stop has no window', () => {
		expect(earliestServiceStart(T0 + 5, undefined)).toBe(T0 + 5);
		expect(earliestServiceStart(T0 + 5, [])).toBe(T0 + 5);
	});

	it('starts on arrival inside a window, both ends included', () => {
		expect(earliestServiceStart(T0, [morning])).toBe(T0);
		expect(earliestServiceStart(T0 + 3_600, [morning])).toBe(T0 + 3_600);
	});

	it('waits for the next window to open, whatever the order of the windows', () => {
		expect(earliestServiceStart(T0 - 60, [afternoon, morning])).toBe(T0);
		expect(earliestServiceStart(T0 + 3_601, [afternoon, morning])).toBe(T0 + 14_400);
	});

	it('answers null once every window has closed', () => {
		expect(earliestServiceStart(T0 + 18_001, [morning, afternoon])).toBeNull();
	});
});

describe('secondsLate', () => {
	it('counts from the close of the last window', () => {
		expect(secondsLate(T0 + 18_090, [afternoon, morning])).toBe(90);
	});

	it('is 0 without a window, or before the last one closes', () => {
		expect(secondsLate(T0 + 18_090, undefined)).toBe(0);
		expect(secondsLate(T0, [morning])).toBe(0);
	});
});

describe('addLoad and overCapacity', () => {
	it('adds loads per dimension without changing the current one', () => {
		const current = { weightKg: 60 };

		expect(addLoad(current, { weightKg: 30, volumeM3: 2 })).toEqual({ weightKg: 90, volumeM3: 2 });
		expect(addLoad(current, undefined)).toEqual({ weightKg: 60 });
		expect(current).toEqual({ weightKg: 60 });
	});

	it('lists each limited dimension over its limit, and leaves the others free', () => {
		expect(overCapacity({ weightKg: 120, volumeM3: 50 }, { weightKg: 100 })).toEqual([
			{ dimension: 'weightKg', excess: 20 }
		]);
		expect(overCapacity({ weightKg: 100 }, { weightKg: 100, volumeM3: 10 })).toEqual([]);
		expect(overCapacity({ weightKg: 500 }, undefined)).toEqual([]);
	});

	describe.each(['constructor', 'toString', 'hasOwnProperty', '__proto__'])(
		'a dimension named %s, like an inherited property',
		(dimension: string) => {
			// Built from entries so that `__proto__` is an own key, as it is in parsed JSON.
			const amount = (value: number) => Object.fromEntries([[dimension, value]]);

			it('adds up from zero, as an own number', () => {
				const total = addLoad({}, amount(12));

				expect(Object.entries(total)).toEqual([[dimension, 12]]);
				expect(Object.entries(addLoad(total, amount(3)))).toEqual([[dimension, 15]]);
			});

			it('is reported over capacity', () => {
				const load = addLoad({}, amount(12));

				expect(overCapacity(load, amount(10))).toEqual([{ dimension, excess: 2 }]);
			});

			it('counts as zero when the load does not list it', () => {
				expect(overCapacity({}, amount(10))).toEqual([]);
				expect(loadAmount({}, dimension)).toBe(0);
			});
		}
	);

	it('adds and compares decimal amounts exactly', () => {
		const total = addLoad({ volumeM3: 0.1 }, { volumeM3: 0.2 });

		expect(total).toEqual({ volumeM3: 0.3 });
		expect(overCapacity(total, { volumeM3: 0.3 })).toEqual([]);
		expect(overCapacity({ volumeM3: 0.4 }, { volumeM3: 0.3 })).toEqual([{ dimension: 'volumeM3', excess: 0.1 }]);
	});
});

describe('exact loads', () => {
	it('holds amounts in millionths of a unit', () => {
		const exact = exactLoadOf({ volumeM3: 0.000001, weightKg: 1_000_000_000 });

		expect([...exact]).toEqual([
			['volumeM3', 1n],
			['weightKg', 1_000_000_000_000_000n]
		]);
		expect(loadOfExact(exact)).toEqual({ volumeM3: 0.000001, weightKg: 1_000_000_000 });
		expect(exactLoadOf(undefined).size).toBe(0);
	});

	it('keeps a sum exact past the whole numbers a float can hold', () => {
		let total = exactLoadOf({});
		for (let stop = 0; stop < 10; stop++) {
			total = addExactLoads(total, exactLoadOf({ weightKg: 999_999_999.999999 }));
		}

		expect(total.get('weightKg')).toBe(9_999_999_999_999_990n);
		expect(exactExcesses(total, exactLoadOf({ weightKg: 1_000_000_000 }))).toEqual([
			{ dimension: 'weightKg', excess: 8_999_999_999.99999 }
		]);
	});
});

describe('serviceSecondsOf and assertTimeWindows', () => {
	it('counts no service time when the stop gives none', () => {
		expect(serviceSecondsOf({ id: 'acme-store' })).toBe(0);
		expect(serviceSecondsOf({ id: 'acme-store', serviceSeconds: 900 })).toBe(900);
	});

	it('refuses a window that closes before it opens', () => {
		expect(() => assertTimeWindows({ id: 'acme-store', timeWindows: [morning] })).not.toThrow();
		expect(() =>
			assertTimeWindows({ id: 'acme-store', timeWindows: [{ opensAt: T0 + 60, closesAt: T0 }] })
		).toThrow('Stop acme-store has a time window that closes before it opens.');
	});

	it('refuses window times that are not whole seconds', () => {
		expect(() =>
			assertTimeWindows({ id: 'acme-store', timeWindows: [morning, { opensAt: T0 + 0.5, closesAt: T0 + 60 }] })
		).toThrow('Stop acme-store: timeWindows[1].opensAt must be a whole number (got 1800000000.5).');
		expect(() =>
			assertTimeWindows({ id: 'acme-store', timeWindows: [{ opensAt: T0, closesAt: Number.NaN }] })
		).toThrow('Stop acme-store: timeWindows[0].closesAt must be a whole number (got NaN).');
	});
});

describe('assertWholeNumber and assertWholeAmount', () => {
	it.each([0, -60, T0])('accepts %p as a whole number', (value: number) => {
		expect(() => assertWholeNumber(value, 'departsAt')).not.toThrow();
	});

	it.each([1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53])('refuses %p as a whole number', (value: number) => {
		expect(() => assertWholeNumber(value, 'departsAt')).toThrow(RangeError);
	});

	it('refuses a negative amount, and accepts zero', () => {
		expect(() => assertWholeAmount(0, 'serviceSeconds')).not.toThrow();
		expect(() => assertWholeAmount(-600, 'serviceSeconds')).toThrow(
			'serviceSeconds cannot be negative (got -600).'
		);
	});
});

describe('assertServiceSeconds', () => {
	it('accepts a stop without service time, or with a whole number of seconds', () => {
		expect(() => assertServiceSeconds({ id: 'acme-store' })).not.toThrow();
		expect(() => assertServiceSeconds({ id: 'acme-store', serviceSeconds: 0 })).not.toThrow();
		expect(() => assertServiceSeconds({ id: 'acme-store', serviceSeconds: 900 })).not.toThrow();
	});

	it.each([
		[-600, 'Stop acme-store: serviceSeconds cannot be negative (got -600).'],
		[1.5, 'Stop acme-store: serviceSeconds must be a whole number (got 1.5).'],
		[Number.NaN, 'Stop acme-store: serviceSeconds must be a whole number (got NaN).'],
		[Number.POSITIVE_INFINITY, 'Stop acme-store: serviceSeconds must be a whole number (got Infinity).']
	])('refuses a service time of %p seconds', (serviceSeconds: number, message: string) => {
		expect(() => assertServiceSeconds({ id: 'acme-store', serviceSeconds })).toThrow(message);
	});
});

describe('assertLoadAmounts', () => {
	it('accepts no load, an empty one, and amounts from zero up', () => {
		expect(() => assertLoadAmounts(undefined, 'Stop acme-store: load')).not.toThrow();
		expect(() => assertLoadAmounts(null, 'Stop acme-store: load')).not.toThrow();
		expect(() => assertLoadAmounts({}, 'Stop acme-store: load')).not.toThrow();
		expect(() => assertLoadAmounts({ weightKg: 0, volumeM3: 2.5 }, 'Stop acme-store: load')).not.toThrow();
	});

	it.each([
		[Number.NaN, 'Stop acme-store: load.weightKg must be a finite number (got NaN).'],
		[Number.NEGATIVE_INFINITY, 'Stop acme-store: load.weightKg must be a finite number (got -Infinity).'],
		[-0.5, 'Stop acme-store: load.weightKg cannot be negative (got -0.5).']
	])('refuses an amount of %p', (weightKg: number, message: string) => {
		expect(() => assertLoadAmounts({ weightKg }, 'Stop acme-store: load')).toThrow(message);
	});

	it('accepts up to 6 decimal places and up to the largest amount', () => {
		expect(() =>
			assertLoadAmounts({ volumeM3: 0.000001, weightKg: 123.456789 }, 'Stop acme-store: load')
		).not.toThrow();
		expect(() => assertLoadAmounts({ weightKg: MAX_LOAD_AMOUNT }, 'Stop acme-store: load')).not.toThrow();
		expect(LOAD_DECIMAL_PLACES).toBe(6);
		expect(MAX_LOAD_AMOUNT).toBe(1_000_000_000);
	});

	it.each([
		[0.0000001, 'Stop acme-store: load.weightKg has more than 6 decimal places (got 1e-7).'],
		[1.0000005, 'Stop acme-store: load.weightKg has more than 6 decimal places (got 1.0000005).'],
		[1_000_000_000.5, 'Stop acme-store: load.weightKg cannot be more than 1000000000 (got 1000000000.5).']
	])('refuses an amount of %p, which millionths cannot hold exactly', (weightKg: number, message: string) => {
		expect(() => assertLoadAmounts({ weightKg }, 'Stop acme-store: load')).toThrow(message);
	});

	it('refuses an amount that is not a number at all, as a parsed request may hold', () => {
		const parsed = JSON.parse('{ "constructor": "12" }');

		expect(() => assertLoadAmounts(parsed, 'Route van-1: capacity')).toThrow(
			'Route van-1: capacity.constructor must be a finite number (got 12).'
		);
	});
});

describe('assertRouteTimes', () => {
	it('accepts whole seconds, and a route without a return limit', () => {
		expect(() => assertRouteTimes({ id: 'van-1', start: depot, departsAt: T0 })).not.toThrow();
		expect(() => assertRouteTimes({ id: 'van-1', start: depot, departsAt: T0, returnBy: null })).not.toThrow();
		expect(() => assertRouteTimes({ id: 'van-1', start: depot, departsAt: T0, returnBy: T0 + 60 })).not.toThrow();
	});

	it('refuses a departure or a return limit that is not whole seconds', () => {
		expect(() => assertRouteTimes({ id: 'van-1', start: depot, departsAt: Number.NaN })).toThrow(
			'Route van-1: departsAt must be a whole number (got NaN).'
		);
		expect(() => assertRouteTimes({ id: 'van-1', start: depot, departsAt: T0, returnBy: T0 + 0.5 })).toThrow(
			'Route van-1: returnBy must be a whole number (got 1800000000.5).'
		);
	});
});
