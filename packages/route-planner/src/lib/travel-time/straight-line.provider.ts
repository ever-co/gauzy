import { GeoPoint } from '../trip.types';
import { TravelEstimate, TravelMatrix, TravelTimeOptions, TravelTimeProvider } from './travel-time.provider';

export const STRAIGHT_LINE_TRAVEL_TIME_KEY = 'straight-line';

/** The mean radius of the Earth (R1 of the International Union of Geodesy and Geophysics), in meters. */
export const EARTH_MEAN_RADIUS_METERS = 6_371_008.8;

/** The speed used when a request gives none. */
export const DEFAULT_AVERAGE_SPEED_KMH = 40;

/** The slowest and the fastest average speed accepted. */
export const MIN_AVERAGE_SPEED_KMH = 1;
export const MAX_AVERAGE_SPEED_KMH = 10_000;

const RADIANS_PER_DEGREE = Math.PI / 180;
const METERS_PER_KILOMETER = 1_000;
const SECONDS_PER_HOUR = 3_600;

/** The longest distance whose meters × 3600 is still a whole number a float holds exactly. */
export const MAX_DISTANCE_METERS = Math.floor(Number.MAX_SAFE_INTEGER / SECONDS_PER_HOUR);
const MAX_LATITUDE = 90;
const MAX_LONGITUDE = 180;

/**
 * The great-circle distance between two points on a sphere of the Earth's mean radius R, by the haversine formula,
 * rounded to whole meters:
 *
 *     h = sin²(Δφ / 2) + cos φ1 · cos φ2 · sin²(Δλ / 2)
 *     d = 2 · R · asin(√h)
 *
 * with φ the latitudes and λ the longitudes in radians. The sphere differs from the WGS 84 ellipsoid by up to about
 * 0.5%, far less than the gap between a straight line and a road.
 */
export function straightLineMeters(from: GeoPoint, to: GeoPoint): number {
	assertGeoPoint(from);
	assertGeoPoint(to);
	const fromLatitude = toRadians(from.latitude);
	const toLatitude = toRadians(to.latitude);
	const latitudeDelta = toRadians(to.latitude - from.latitude);
	const longitudeDelta = toRadians(to.longitude - from.longitude);
	const latitudeTerm = squaredSineOfHalf(latitudeDelta);
	const cosines = Math.cos(fromLatitude) * Math.cos(toLatitude);
	const longitudeTerm = cosines * squaredSineOfHalf(longitudeDelta);
	// Rounding can carry h a hair above 1 for two antipodal points, where asin is undefined.
	const haversine = Math.min(1, latitudeTerm + longitudeTerm);
	const centralAngle = 2 * Math.asin(Math.sqrt(haversine));
	return Math.round(EARTH_MEAN_RADIUS_METERS * centralAngle);
}

/**
 * The whole seconds it takes to cover a distance at an average speed, rounded up so an arrival is never early:
 *
 *     seconds = ⌈meters × 3600 / (km/h × 1000)⌉
 */
export function travelSecondsAt(distanceMeters: number, averageSpeedKmh: number): number {
	assertSpeed(averageSpeedKmh);
	assertDistance(distanceMeters);
	const meterSeconds = distanceMeters * SECONDS_PER_HOUR;
	const metersPerHour = averageSpeedKmh * METERS_PER_KILOMETER;
	return Math.ceil(meterSeconds / metersPerHour);
}

/** The straight-line distance between two points and its travel time at an average speed. */
export function estimateStraightLine(from: GeoPoint, to: GeoPoint, averageSpeedKmh: number): TravelEstimate {
	const distanceMeters = straightLineMeters(from, to);
	const travelSeconds = travelSecondsAt(distanceMeters, averageSpeedKmh);
	return { distanceMeters, travelSeconds };
}

/** Travel times without any outside service: the straight-line distance at the request's average speed. */
export class StraightLineTravelTimeProvider implements TravelTimeProvider {
	readonly key = STRAIGHT_LINE_TRAVEL_TIME_KEY;

	async matrix(points: readonly GeoPoint[], options: TravelTimeOptions = {}): Promise<TravelMatrix> {
		const averageSpeedKmh = options.averageSpeedKmh ?? DEFAULT_AVERAGE_SPEED_KMH;
		assertSpeed(averageSpeedKmh);
		return points.map((from) => travelRow(from, points, averageSpeedKmh));
	}
}

function travelRow(from: GeoPoint, points: readonly GeoPoint[], averageSpeedKmh: number): TravelEstimate[] {
	return points.map((to) => estimateStraightLine(from, to, averageSpeedKmh));
}

function toRadians(degrees: number): number {
	return degrees * RADIANS_PER_DEGREE;
}

function squaredSineOfHalf(angle: number): number {
	const sine = Math.sin(angle / 2);
	return sine ** 2;
}

function assertGeoPoint(point: GeoPoint): void {
	const latitudeValid = isWithin(point.latitude, MAX_LATITUDE);
	const longitudeValid = isWithin(point.longitude, MAX_LONGITUDE);
	if (latitudeValid && longitudeValid) {
		return;
	}
	throw new RangeError(
		`A position needs a latitude from -90 to 90 and a longitude from -180 to 180 (got ${point.latitude}, ${point.longitude}).`
	);
}

function isWithin(value: number, limit: number): boolean {
	return Number.isFinite(value) && Math.abs(value) <= limit;
}

/**
 * Refuses a speed outside what any route travels at. Up to the fastest one, a positive distance still takes at least
 * a second; a speed near the largest number would round a trip down to no time at all.
 */
function assertSpeed(averageSpeedKmh: number): void {
	const fastEnough = averageSpeedKmh >= MIN_AVERAGE_SPEED_KMH;
	const slowEnough = averageSpeedKmh <= MAX_AVERAGE_SPEED_KMH;
	if (fastEnough && slowEnough) {
		return;
	}
	throw new RangeError(
		`The average speed must be from ${MIN_AVERAGE_SPEED_KMH} to ${MAX_AVERAGE_SPEED_KMH} km/h (got ${averageSpeedKmh}).`
	);
}

/** Refuses a distance that is not whole meters, or so long that its travel time in seconds would not be exact. */
function assertDistance(distanceMeters: number): void {
	const whole = Number.isSafeInteger(distanceMeters);
	const inRange = distanceMeters >= 0 && distanceMeters <= MAX_DISTANCE_METERS;
	if (whole && inRange) {
		return;
	}
	throw new RangeError(
		`A distance must be a whole number of meters from 0 to ${MAX_DISTANCE_METERS} (got ${distanceMeters}).`
	);
}
