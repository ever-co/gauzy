import { GeoPoint } from '../trip.types';

/** The distance and the travel time from one point to another, in whole meters and whole seconds. */
export interface TravelEstimate {
	distanceMeters: number;
	travelSeconds: number;
}

/** `matrix[i][j]` is the travel from `points[i]` to `points[j]`. */
export type TravelMatrix = TravelEstimate[][];

export interface TravelTimeOptions {
	/** The speed of the providers that estimate from distance; a provider that knows the roads may ignore it. */
	averageSpeedKmh?: number;
}

/**
 * Supplies distances and travel times to the route planners: the straight-line estimate of this package, or a
 * provider plugin that knows the roads.
 */
export interface TravelTimeProvider {
	/** Unique among the registered providers, and stored with each plan it served. */
	readonly key: string;
	/** The travel between every ordered pair of points. */
	matrix(points: readonly GeoPoint[], options?: TravelTimeOptions): Promise<TravelMatrix>;
}
