import { BadRequestException } from '@nestjs/common';
import { IRatingScaleBand, IRatingScalePoint, PERFORMANCE_LIMITS, PerformanceErrorCode } from '@gauzy/contracts';

/** @returns The score with the decimals a score keeps, which also takes the noise of binary fractions off it. */
function roundScore(score: number): number {
	const factor = 10 ** PERFORMANCE_LIMITS.scoreDecimals;
	return Math.round(score * factor) / factor;
}

function invalidPoints(message: string): BadRequestException {
	return new BadRequestException({ message, code: PerformanceErrorCode.SCALE_POINTS_INVALID });
}

function invalidBands(message: string): BadRequestException {
	return new BadRequestException({ message, code: PerformanceErrorCode.SCALE_BANDS_INVALID });
}

/**
 * The points of a scale as they are stored: lowest first, each with a description or null.
 *
 * @throws BadRequestException unless there are 3 to 10 of them, each with a value of its own.
 */
export function orderedPoints(points: readonly IRatingScalePoint[]): IRatingScalePoint[] {
	const { minScalePoints, maxScalePoints } = PERFORMANCE_LIMITS;
	if (points.length < minScalePoints || points.length > maxScalePoints) {
		throw invalidPoints(`A scale has ${minScalePoints} to ${maxScalePoints} points`);
	}
	const values = new Set(points.map((point) => point.value));
	if (values.size < points.length) {
		throw invalidPoints('Each point of a scale has a value of its own');
	}
	return points
		.map(({ value, label, description }) => ({ value, label, description: description ?? null }))
		.sort((left, right) => left.value - right.value);
}

/** Whether two scales have the same point values, so that the bands of one fit the other. */
export function hasSamePoints(left: readonly IRatingScalePoint[], right: readonly IRatingScalePoint[]): boolean {
	return left.length === right.length && left.every((point, index) => point.value === right[index].value);
}

/**
 * The bands that give each score the point nearest to it, and a score between two points the higher one.
 *
 * @param points The points, lowest first.
 */
export function nearestPointBands(points: readonly IRatingScalePoint[]): IRatingScaleBand[] {
	const values = points.map((point) => point.value);
	const limits = values.slice(1).map((value, index) => (values[index] + value) / 2);
	const starts = [values[0], ...limits];
	const ends = [...limits, values[values.length - 1]];
	return values.map((point, index) => ({ min: starts[index], max: ends[index], point }));
}

/**
 * The bands somebody wrote, as they are stored: lowest first.
 *
 * @param bands The bands.
 * @param points The points of the scale, lowest first.
 * @throws BadRequestException unless each point has one band, the bands follow the order of the points without a gap
 * or an overlap, and together they hold every score from the lowest point to the highest.
 */
export function orderedBands(
	bands: readonly IRatingScaleBand[],
	points: readonly IRatingScalePoint[]
): IRatingScaleBand[] {
	const ordered = bands
		.map(({ min, max, point }) => ({ min: roundScore(min), max: roundScore(max), point }))
		.sort((left, right) => left.min - right.min);
	const followsPoints =
		ordered.length === points.length && ordered.every((band, index) => band.point === points[index].value);
	if (!followsPoints) {
		throw invalidBands('Each point of a scale has one band, in the order of the points');
	}
	if (ordered.some((band) => band.min >= band.max)) {
		throw invalidBands('A band starts below the score it ends at');
	}
	const isContinuous = ordered.every((band, index) => index === 0 || band.min === ordered[index - 1].max);
	if (!isContinuous) {
		throw invalidBands('A band starts at the score the one before it ends at');
	}
	const last = points.length - 1;
	const holdsEveryScore = ordered[0].min <= points[0].value && ordered[last].max >= points[last].value;
	if (!holdsEveryScore) {
		throw invalidBands('The bands hold every score from the lowest point to the highest');
	}
	return ordered;
}

/**
 * Turns a score into a point of the scale.
 *
 * @param bands The bands of the scale, lowest first.
 * @param score The score, or none when it could not be computed.
 * @returns The value of the point; null without a score.
 */
export function pointForScore(bands: readonly IRatingScaleBand[], score: number | null | undefined): number | null {
	if (bands.length === 0 || !Number.isFinite(score)) {
		return null;
	}
	const rounded = roundScore(score);
	const last = bands[bands.length - 1];
	// A score below the first band is within its limit as well, and one above the last band gets the last point.
	const band = bands.find((candidate) => rounded < candidate.max) ?? last;
	return band.point;
}
