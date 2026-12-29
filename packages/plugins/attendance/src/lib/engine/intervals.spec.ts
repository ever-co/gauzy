import {
	gapsBetween,
	intersectSpans,
	joinSpans,
	lastMinutes,
	minuteOf,
	minutesAround,
	minutesIn,
	subtractSpans
} from './intervals';

const span = (from: number, to: number) => ({ from, to });

describe('minute spans', () => {
	it('read the minute a clock shows', () => {
		expect(minuteOf(new Date('1970-01-01T01:10:59.999Z'))).toBe(70);
	});

	it('join what overlaps, touches or lies inside, in any order, and drop what is empty or upside down', () => {
		expect(
			joinSpans([span(50, 60), span(10, 20), span(15, 30), span(12, 14), span(30, 40), span(5, 5), span(9, 3)])
		).toEqual([span(10, 40), span(50, 60)]);
	});

	it('take others out of the middle, the edges and the whole', () => {
		expect(subtractSpans([span(0, 100)], [span(20, 30), span(90, 120), span(-5, 10)])).toEqual([
			span(10, 20),
			span(30, 90)
		]);
		expect(subtractSpans([span(0, 10)], [span(0, 10)])).toEqual([]);
		expect(subtractSpans([span(0, 10)], [])).toEqual([span(0, 10)]);
	});

	it('keep what two lists share', () => {
		expect(intersectSpans([span(0, 10), span(20, 30)], [span(5, 25)])).toEqual([span(5, 10), span(20, 25)]);
	});

	it('count every minute once', () => {
		expect(minutesIn([span(0, 10), span(5, 15), span(20, 25)])).toBe(20);
		expect(minutesIn([])).toBe(0);
	});

	it('find the time between them, and none outside', () => {
		expect(gapsBetween([span(20, 30), span(0, 10), span(30, 40), span(50, 60)])).toEqual([
			span(10, 20),
			span(40, 50)
		]);
	});

	it('split at a minute, inside a span and between two', () => {
		expect(minutesAround([span(0, 10), span(20, 30)], 25)).toEqual({ before: 15, after: 5 });
		expect(minutesAround([span(0, 10), span(20, 30)], 15)).toEqual({ before: 10, after: 10 });
	});

	it('take the last minutes over several spans, and no more than there are', () => {
		expect(lastMinutes([span(0, 10), span(20, 30)], 15)).toEqual([span(5, 10), span(20, 30)]);
		expect(lastMinutes([span(0, 10)], 99)).toEqual([span(0, 10)]);
		expect(lastMinutes([span(0, 10)], 0)).toEqual([]);
	});
});
