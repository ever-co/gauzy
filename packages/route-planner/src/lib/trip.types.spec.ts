import {
	GeoPoint,
	PlannedRoute,
	PlannedStop,
	StopLock,
	TimeWindow,
	TripLeg,
	TripPlanReason,
	TripPlanRequest,
	TripPlanResult,
	TripRoute,
	TripStop,
	TripViolation,
	UnplacedStop
} from './trip.types';

/**
 * Every field of `T` made required: a sample typed with it stops compiling when a field is added to or removed from
 * `T`, so the key lists below are a snapshot of the shapes.
 */
type Complete<T> = { [K in keyof T]-?: T[K] };

const depot: Complete<GeoPoint> = { latitude: 48.8566, longitude: 2.3522 };
const customer: Complete<GeoPoint> = { latitude: 48.8606, longitude: 2.3376 };
const morning: Complete<TimeWindow> = { opensAt: 1_800_000_000, closesAt: 1_800_003_600 };
const lock: Complete<StopLock> = { routeId: 'van-1', position: 0 };

const stop: Complete<TripStop> = {
	id: 'acme-store',
	location: customer,
	serviceSeconds: 600,
	timeWindows: [morning],
	load: { weightKg: 120, volumeM3: 1.5 },
	lock
};

const route: Complete<TripRoute> = {
	id: 'van-1',
	start: depot,
	end: depot,
	departsAt: 1_799_998_200,
	returnBy: 1_800_028_800,
	capacity: { weightKg: 900, volumeM3: 10 }
};

const request: Complete<TripPlanRequest> = {
	routes: [route],
	stops: [stop],
	averageSpeedKmh: 30,
	seed: 7,
	timeBudgetMs: 2_000
};

const outbound: Complete<TripLeg> = {
	fromStopId: null,
	toStopId: 'acme-store',
	departsAt: 1_799_998_200,
	arrivesAt: 1_799_998_340,
	distanceMeters: 1_164,
	travelSeconds: 140
};

const plannedStop: Complete<PlannedStop> = {
	stopId: 'acme-store',
	arrivesAt: 1_799_998_340,
	waitSeconds: 1_660,
	startsAt: 1_800_000_000,
	departsAt: 1_800_000_600,
	locked: true
};

const plannedRoute: Complete<PlannedRoute> = {
	routeId: 'van-1',
	stops: [plannedStop],
	legs: [outbound, { ...outbound, fromStopId: 'acme-store', toStopId: null }],
	departsAt: 1_799_998_200,
	returnsAt: 1_800_000_740,
	distanceMeters: 2_328,
	travelSeconds: 280,
	waitSeconds: 1_660,
	serviceSeconds: 600,
	load: { weightKg: 120, volumeM3: 1.5 }
};

const unplaced: Complete<UnplacedStop> = { stopId: 'marie-workshop', reason: TripPlanReason.NO_LOCATION };

const violation: Complete<TripViolation> = {
	reason: TripPlanReason.CAPACITY,
	routeId: 'van-1',
	stopId: 'acme-store',
	excess: 20,
	dimension: 'weightKg'
};

const result: Complete<TripPlanResult> = {
	routes: [plannedRoute],
	unplaced: [unplaced],
	violations: [violation],
	distanceMeters: 2_328,
	travelSeconds: 280,
	waitSeconds: 1_660,
	plannerKey: 'nearest-neighbor',
	travelTimeProviderKey: 'straight-line'
};

describe('trip types', () => {
	it.each([
		['GeoPoint', depot, ['latitude', 'longitude']],
		['TimeWindow', morning, ['opensAt', 'closesAt']],
		['StopLock', lock, ['routeId', 'position']],
		['TripStop', stop, ['id', 'location', 'serviceSeconds', 'timeWindows', 'load', 'lock']],
		['TripRoute', route, ['id', 'start', 'end', 'departsAt', 'returnBy', 'capacity']],
		['TripPlanRequest', request, ['routes', 'stops', 'averageSpeedKmh', 'seed', 'timeBudgetMs']],
		['TripLeg', outbound, ['fromStopId', 'toStopId', 'departsAt', 'arrivesAt', 'distanceMeters', 'travelSeconds']],
		['PlannedStop', plannedStop, ['stopId', 'arrivesAt', 'waitSeconds', 'startsAt', 'departsAt', 'locked']],
		[
			'PlannedRoute',
			plannedRoute,
			[
				'routeId',
				'stops',
				'legs',
				'departsAt',
				'returnsAt',
				'distanceMeters',
				'travelSeconds',
				'waitSeconds',
				'serviceSeconds',
				'load'
			]
		],
		['UnplacedStop', unplaced, ['stopId', 'reason']],
		['TripViolation', violation, ['reason', 'routeId', 'stopId', 'excess', 'dimension']],
		[
			'TripPlanResult',
			result,
			[
				'routes',
				'unplaced',
				'violations',
				'distanceMeters',
				'travelSeconds',
				'waitSeconds',
				'plannerKey',
				'travelTimeProviderKey'
			]
		]
	])('%s keeps its fields', (_name: string, sample: object, fields: string[]) => {
		expect(Object.keys(sample)).toEqual(fields);
	});

	it('keeps the reason codes stored with plans', () => {
		expect(Object.values(TripPlanReason)).toEqual([
			'NO_LOCATION',
			'NO_ROUTE',
			'TIME_WINDOW',
			'CAPACITY',
			'ROUTE_HOURS'
		]);
	});

	it('keeps a request and a plan as plain data that survives a JSON round trip', () => {
		expect(JSON.parse(JSON.stringify(request))).toEqual(request);
		expect(JSON.parse(JSON.stringify(result))).toEqual(result);
	});
});
