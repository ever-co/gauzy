import { RoutePlannerRegistry } from '../route-planner.registry';
import { GeoPoint } from '../trip.types';
import {
	DEFAULT_AVERAGE_SPEED_KMH,
	MAX_AVERAGE_SPEED_KMH,
	MAX_DISTANCE_METERS,
	MIN_AVERAGE_SPEED_KMH,
	STRAIGHT_LINE_TRAVEL_TIME_KEY,
	StraightLineTravelTimeProvider,
	estimateStraightLine,
	straightLineMeters,
	travelSecondsAt
} from './straight-line.provider';

const origin: GeoPoint = { latitude: 0, longitude: 0 };
const oneDegreeEast: GeoPoint = { latitude: 0, longitude: 1 };
const oneDegreeNorth: GeoPoint = { latitude: 1, longitude: 0 };
const northPole: GeoPoint = { latitude: 90, longitude: 0 };
const acmeDepot: GeoPoint = { latitude: 48.8566, longitude: 2.3522 };
const acmeWarehouse: GeoPoint = { latitude: 45.764, longitude: 4.8357 };

describe('straightLineMeters', () => {
	it('is zero between a point and itself', () => {
		expect(straightLineMeters(acmeDepot, acmeDepot)).toBe(0);
	});

	it('measures one degree of a great circle as R x pi / 180, in whole meters', () => {
		expect(straightLineMeters(origin, oneDegreeEast)).toBe(111_195);
		expect(straightLineMeters(origin, oneDegreeNorth)).toBe(111_195);
	});

	it('measures a quarter of a great circle from the equator to a pole', () => {
		expect(straightLineMeters(origin, northPole)).toBe(10_007_557);
	});

	it('measures half a great circle between antipodal points instead of failing', () => {
		expect(straightLineMeters({ latitude: 45, longitude: 10 }, { latitude: -45, longitude: -170 })).toBe(
			20_015_114
		);
	});

	it('gives the same distance both ways', () => {
		expect(straightLineMeters(acmeDepot, acmeWarehouse)).toBe(391_499);
		expect(straightLineMeters(acmeWarehouse, acmeDepot)).toBe(391_499);
	});

	it.each([
		{ latitude: 90.5, longitude: 0 },
		{ latitude: 0, longitude: -180.5 },
		{ latitude: Number.NaN, longitude: 0 }
	])('refuses a position off the globe: %o', (point: GeoPoint) => {
		expect(() => straightLineMeters(origin, point)).toThrow(RangeError);
	});
});

describe('travelSecondsAt', () => {
	it('rounds a partial second up, so an arrival is never early', () => {
		expect(travelSecondsAt(111_195, 36)).toBe(11_120);
	});

	it('adds no second when the distance divides evenly', () => {
		expect(travelSecondsAt(36_000, 36)).toBe(3_600);
		expect(travelSecondsAt(0, 36)).toBe(0);
	});

	it.each([0, -30, Number.NaN, Number.POSITIVE_INFINITY])('refuses an average speed of %p km/h', (speed: number) => {
		expect(() => travelSecondsAt(1_000, speed)).toThrow(RangeError);
	});

	it.each([Number.MAX_VALUE, 1_000_000, 10_001, 0.5])(
		'refuses %p km/h, outside 1 to 10,000 km/h, instead of rounding a trip down to no time',
		(speed: number) => {
			expect(() => travelSecondsAt(111_195, speed)).toThrow(
				`The average speed must be from 1 to 10000 km/h (got ${speed}).`
			);
		}
	);

	it('accepts the slowest and the fastest speed, and takes at least a second for any distance', () => {
		expect(MIN_AVERAGE_SPEED_KMH).toBe(1);
		expect(MAX_AVERAGE_SPEED_KMH).toBe(10_000);
		expect(travelSecondsAt(1, MAX_AVERAGE_SPEED_KMH)).toBe(1);
		expect(travelSecondsAt(111_195, MAX_AVERAGE_SPEED_KMH)).toBe(41);
		expect(travelSecondsAt(20_015_114, MIN_AVERAGE_SPEED_KMH)).toBe(72_054_411);
	});

	it('answers a whole number of seconds for the longest distance it accepts', () => {
		const seconds = travelSecondsAt(MAX_DISTANCE_METERS, MIN_AVERAGE_SPEED_KMH);

		expect(Number.isSafeInteger(seconds)).toBe(true);
		expect(seconds).toBe(Math.ceil((MAX_DISTANCE_METERS * 3_600) / 1_000));
	});

	it.each([-1, 1.5, Number.NaN, MAX_DISTANCE_METERS + 1])('refuses a distance of %p meters', (meters: number) => {
		expect(() => travelSecondsAt(meters, 36)).toThrow(
			`A distance must be a whole number of meters from 0 to ${MAX_DISTANCE_METERS} (got ${meters}).`
		);
	});
});

describe('StraightLineTravelTimeProvider', () => {
	const provider = new StraightLineTravelTimeProvider();

	it('is keyed straight-line', () => {
		expect(provider.key).toBe(STRAIGHT_LINE_TRAVEL_TIME_KEY);
		expect(STRAIGHT_LINE_TRAVEL_TIME_KEY).toBe('straight-line');
	});

	it('answers the travel from every point to every point at the request speed', async () => {
		const matrix = await provider.matrix([origin, oneDegreeEast], { averageSpeedKmh: 36 });

		expect(matrix).toEqual([
			[
				{ distanceMeters: 0, travelSeconds: 0 },
				{ distanceMeters: 111_195, travelSeconds: 11_120 }
			],
			[
				{ distanceMeters: 111_195, travelSeconds: 11_120 },
				{ distanceMeters: 0, travelSeconds: 0 }
			]
		]);
	});

	it('uses the default average speed when the request gives none', async () => {
		const matrix = await provider.matrix([origin, oneDegreeEast]);

		expect(DEFAULT_AVERAGE_SPEED_KMH).toBe(40);
		expect(matrix[0][1]).toEqual(estimateStraightLine(origin, oneDegreeEast, 40));
		expect(matrix[0][1].travelSeconds).toBe(10_008);
	});

	it('answers an empty matrix for no points', async () => {
		await expect(provider.matrix([])).resolves.toEqual([]);
	});

	it('refuses an average speed that is not positive', async () => {
		await expect(provider.matrix([origin], { averageSpeedKmh: 0 })).rejects.toThrow(RangeError);
	});

	it('refuses a speed so high that a trip would take no time', async () => {
		await expect(provider.matrix([origin, oneDegreeEast], { averageSpeedKmh: Number.MAX_VALUE })).rejects.toThrow(
			RangeError
		);
	});
});

describe('straight-line travel times as the fallback', () => {
	it('serves the plans when no travel-time provider is configured', async () => {
		const registry = new RoutePlannerRegistry();

		const result = await registry.plan({
			routes: [{ id: 'van-1', start: origin, departsAt: 1_800_000_000 }],
			stops: [{ id: 'acme-store', location: oneDegreeEast }],
			averageSpeedKmh: 36
		});

		expect(registry.resolveTravelTimeProvider()).toBeInstanceOf(StraightLineTravelTimeProvider);
		expect(result.travelTimeProviderKey).toBe(STRAIGHT_LINE_TRAVEL_TIME_KEY);
		expect(result.routes[0].legs.map((leg) => leg.distanceMeters)).toEqual([111_195, 111_195]);
		expect(result.travelSeconds).toBe(2 * 11_120);
	});
});
