import { BadRequestException } from '@nestjs/common';
import { IRatingScaleBand, IRatingScalePoint, PerformanceErrorCode } from '@gauzy/contracts';
import { hasSamePoints, nearestPointBands, orderedBands, orderedPoints, pointForScore } from './rating-scale.rules';

const pointsOf = (...values: number[]): IRatingScalePoint[] =>
	values.map((value) => ({ value, label: `Point ${value}` }));
const band = (min: number, max: number, point: number): IRatingScaleBand => ({ min, max, point });

/** The code a rule refuses the input with; none when it takes it. */
function refusalOf(work: () => unknown): string | undefined {
	try {
		work();
	} catch (error) {
		expect(error).toBeInstanceOf(BadRequestException);
		return (error as BadRequestException).getResponse()['code'];
	}
	return undefined;
}

describe('the points of a scale', () => {
	it.each([
		['two', pointsOf(1, 2), PerformanceErrorCode.SCALE_POINTS_INVALID],
		['three', pointsOf(1, 2, 3), undefined],
		['ten', pointsOf(1, 2, 3, 4, 5, 6, 7, 8, 9, 10), undefined],
		['eleven', pointsOf(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10), PerformanceErrorCode.SCALE_POINTS_INVALID],
		['a repeated value among', pointsOf(1, 2, 2), PerformanceErrorCode.SCALE_POINTS_INVALID]
	])('%s: refused with %s', (_name, points, code) => {
		expect(refusalOf(() => orderedPoints(points))).toBe(code);
	});

	it('are kept lowest first, without anything else a point carries', () => {
		const points = [
			{ value: 3, label: 'High', color: 'red' },
			{ value: 1, label: 'Low' },
			{ value: 2, label: 'Mid' }
		];

		expect(orderedPoints(points)).toEqual([
			{ value: 1, label: 'Low', description: null },
			{ value: 2, label: 'Mid', description: null },
			{ value: 3, label: 'High', description: null }
		]);
	});

	it('are the same when their values are, whatever their labels', () => {
		const relabelled = [
			{ value: 1, label: 'Low' },
			{ value: 2, label: 'Mid' },
			{ value: 3, label: 'High' }
		];

		expect(hasSamePoints(pointsOf(1, 2, 3), relabelled)).toBe(true);
		expect(hasSamePoints(pointsOf(1, 2, 3), pointsOf(1, 2, 4))).toBe(false);
		expect(hasSamePoints(pointsOf(1, 2, 3), pointsOf(1, 2, 3, 4))).toBe(false);
	});
});

describe('the bands of a scale', () => {
	const points = pointsOf(1, 2, 3);

	it('give each point the scores nearest to it when nobody wrote any, and those are bands of the scale', () => {
		const bands = nearestPointBands(pointsOf(1, 2, 3, 4, 5));

		expect(bands).toEqual([
			band(1, 1.5, 1),
			band(1.5, 2.5, 2),
			band(2.5, 3.5, 3),
			band(3.5, 4.5, 4),
			band(4.5, 5, 5)
		]);
		expect(orderedBands(bands, pointsOf(1, 2, 3, 4, 5))).toEqual(bands);
		expect(nearestPointBands(pointsOf(0, 5, 10))).toEqual([band(0, 2.5, 0), band(2.5, 7.5, 5), band(7.5, 10, 10)]);
	});

	it('are kept lowest first', () => {
		expect(orderedBands([band(2.5, 3, 3), band(1, 2, 1), band(2, 2.5, 2)], points)).toEqual([
			band(1, 2, 1),
			band(2, 2.5, 2),
			band(2.5, 3, 3)
		]);
	});

	it.each([
		['a point without a band', [band(1, 2, 1), band(2, 3, 3)]],
		['two bands for a point', [band(1, 1.5, 1), band(1.5, 2, 1), band(2, 3, 3)]],
		['a band for no point', [band(1, 1.5, 1), band(1.5, 2.5, 2), band(2.5, 3, 4)]],
		['bands against the order of the points', [band(1, 1.5, 2), band(1.5, 2.5, 1), band(2.5, 3, 3)]],
		['a gap', [band(1, 1.5, 1), band(1.6, 2.5, 2), band(2.5, 3, 3)]],
		['an overlap', [band(1, 1.6, 1), band(1.5, 2.5, 2), band(2.5, 3, 3)]],
		['an empty band', [band(1, 1, 1), band(1, 2.5, 2), band(2.5, 3, 3)]],
		['no band for the lowest point itself', [band(1.1, 1.5, 1), band(1.5, 2.5, 2), band(2.5, 3, 3)]],
		['no band for the highest point itself', [band(1, 1.5, 1), band(1.5, 2.5, 2), band(2.5, 2.9, 3)]],
		['no band at all', []]
	])('are refused with %s', (_name, bands) => {
		expect(refusalOf(() => orderedBands(bands, points))).toBe(PerformanceErrorCode.SCALE_BANDS_INVALID);
	});
});

describe('the point of a score', () => {
	const bands = nearestPointBands(pointsOf(1, 2, 3, 4, 5));

	it.each([
		[1, 1],
		[1.49, 1],
		[1.5, 2],
		[3.499, 3],
		[4.5, 5],
		[5, 5],
		[0.2, 1],
		[7, 5]
	])('%s is point %s', (score, point) => {
		expect(pointForScore(bands, score)).toBe(point);
	});

	it('is not moved by the noise of binary fractions', () => {
		// 1.1 + 0.4 is 1.5, and 0.1 * 3 + 1.2 is 1.5000000000000002 in binary fractions.
		expect(pointForScore(bands, 0.1 * 3 + 1.2)).toBe(2);
		expect(pointForScore(bands, 1.4999999999999998)).toBe(2);
	});

	it.each([[null], [undefined], [NaN]])('is none for %s', (score) => {
		expect(pointForScore(bands, score)).toBeNull();
	});
});
