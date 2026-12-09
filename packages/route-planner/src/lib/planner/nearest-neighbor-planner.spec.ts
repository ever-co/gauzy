import { RoutePlannerContext } from '../route-planner.contract';
import { StraightLineTravelTimeProvider } from '../travel-time/straight-line.provider';
import { GeoPoint, TripPlanReason, TripPlanRequest, TripRoute, TripStop } from '../trip.types';
import { NEAREST_NEIGHBOR_PLANNER_KEY, NearestNeighborPlanner } from './nearest-neighbor-planner';

/*
 * Points on the equator, 0.01 degree apart: 1,112 m between neighbors, 2,224 m two apart and 3,336 m three apart.
 * At 36 km/h (10 m/s, rounded up to whole seconds) that is 112 s, 223 s and 334 s.
 */
const depot: GeoPoint = { latitude: 0, longitude: 0 };
const east1: GeoPoint = { latitude: 0, longitude: 0.01 };
const east2: GeoPoint = { latitude: 0, longitude: 0.02 };
const east3: GeoPoint = { latitude: 0, longitude: 0.03 };
const west1: GeoPoint = { latitude: 0, longitude: -0.01 };

const T0 = 1_800_000_000;
const SPEED_KMH = 36;

function van(overrides: Partial<TripRoute> = {}): TripRoute {
	return { id: 'van-1', start: depot, departsAt: T0, ...overrides };
}

function stop(id: string, location: GeoPoint, overrides: Partial<TripStop> = {}): TripStop {
	return { id, location, ...overrides };
}

function request(routes: TripRoute[], stops: TripStop[]): TripPlanRequest {
	return { routes, stops, averageSpeedKmh: SPEED_KMH };
}

function context(): RoutePlannerContext {
	return { travelTimes: new StraightLineTravelTimeProvider() };
}

function stopOrder(plan: { routes: { stops: { stopId: string }[] }[] }, routeIndex = 0): string[] {
	return plan.routes[routeIndex].stops.map((planned) => planned.stopId);
}

describe('NearestNeighborPlanner', () => {
	const planner = new NearestNeighborPlanner();

	it('is keyed nearest-neighbor', () => {
		expect(planner.key).toBe(NEAREST_NEIGHBOR_PLANNER_KEY);
		expect(NEAREST_NEIGHBOR_PLANNER_KEY).toBe('nearest-neighbor');
	});

	it('returns an empty plan for an empty request without asking for travel times', async () => {
		const travelTimes = new StraightLineTravelTimeProvider();
		const matrix = jest.spyOn(travelTimes, 'matrix');

		const plan = await planner.plan(request([], []), { travelTimes });

		expect(plan).toEqual({
			routes: [],
			unplaced: [],
			violations: [],
			distanceMeters: 0,
			travelSeconds: 0,
			waitSeconds: 0
		});
		expect(matrix).not.toHaveBeenCalled();
	});

	it('keeps a route without stops at its start, without legs', async () => {
		const plan = await planner.plan(request([van()], []), context());

		expect(plan.routes).toEqual([
			{
				routeId: 'van-1',
				stops: [],
				legs: [],
				departsAt: T0,
				returnsAt: T0,
				distanceMeters: 0,
				travelSeconds: 0,
				waitSeconds: 0,
				serviceSeconds: 0,
				load: {}
			}
		]);
	});

	it('plans one stop as a round trip with its arrival, service and departure', async () => {
		const plan = await planner.plan(
			request([van()], [stop('acme-store', east1, { serviceSeconds: 300, load: { weightKg: 40 } })]),
			context()
		);

		expect(plan).toEqual({
			routes: [
				{
					routeId: 'van-1',
					stops: [
						{
							stopId: 'acme-store',
							arrivesAt: T0 + 112,
							waitSeconds: 0,
							startsAt: T0 + 112,
							departsAt: T0 + 412,
							locked: false
						}
					],
					legs: [
						{
							fromStopId: null,
							toStopId: 'acme-store',
							departsAt: T0,
							arrivesAt: T0 + 112,
							distanceMeters: 1_112,
							travelSeconds: 112
						},
						{
							fromStopId: 'acme-store',
							toStopId: null,
							departsAt: T0 + 412,
							arrivesAt: T0 + 524,
							distanceMeters: 1_112,
							travelSeconds: 112
						}
					],
					departsAt: T0,
					returnsAt: T0 + 524,
					distanceMeters: 2_224,
					travelSeconds: 224,
					waitSeconds: 0,
					serviceSeconds: 300,
					load: { weightKg: 40 }
				}
			],
			unplaced: [],
			violations: [],
			distanceMeters: 2_224,
			travelSeconds: 224,
			waitSeconds: 0
		});
	});

	it('asks the provider once for the whole request, at the request speed', async () => {
		const travelTimes = new StraightLineTravelTimeProvider();
		const matrix = jest.spyOn(travelTimes, 'matrix');

		await planner.plan(request([van()], [stop('a', east1), stop('b', east2)]), { travelTimes });

		expect(matrix).toHaveBeenCalledTimes(1);
		expect(matrix).toHaveBeenCalledWith([depot, depot, east1, east2], { averageSpeedKmh: SPEED_KMH });
	});

	it('visits the nearest stop next, whatever the order of the request', async () => {
		const plan = await planner.plan(
			request([van()], [stop('far', east3), stop('near', east1), stop('middle', east2)]),
			context()
		);

		expect(stopOrder(plan)).toEqual(['near', 'middle', 'far']);
		expect(plan.travelSeconds).toBe(112 + 112 + 112 + 334);
		expect(plan.distanceMeters).toBe(1_112 * 3 + 3_336);
	});

	it('gives a tie to the stop listed first, so the plan is the same on every run', async () => {
		const tied = request([van()], [stop('west', west1), stop('east', east1)]);

		const first = await planner.plan(tied, context());
		const second = await planner.plan(tied, context());

		expect(stopOrder(first)).toEqual(['west', 'east']);
		expect(second).toEqual(first);
	});

	it('serves first the stop that can start soonest, and waits for a window to open', async () => {
		const opensLater = { opensAt: T0 + 3_600, closesAt: T0 + 7_200 };

		const plan = await planner.plan(
			request([van()], [stop('near-later', east1, { timeWindows: [opensLater] }), stop('far-now', east3)]),
			context()
		);

		expect(stopOrder(plan)).toEqual(['far-now', 'near-later']);
		expect(plan.routes[0].stops[1]).toEqual({
			stopId: 'near-later',
			arrivesAt: T0 + 334 + 223,
			waitSeconds: 3_600 - 557,
			startsAt: T0 + 3_600,
			departsAt: T0 + 3_600,
			locked: false
		});
		expect(plan.waitSeconds).toBe(3_043);
	});

	it('picks the window that opens soonest when a stop has several', async () => {
		const plan = await planner.plan(
			request(
				[van()],
				[
					stop('acme-store', east1, {
						timeWindows: [
							{ opensAt: T0 + 7_200, closesAt: T0 + 9_000 },
							{ opensAt: T0 + 1_800, closesAt: T0 + 3_600 }
						]
					})
				]
			),
			context()
		);

		expect(plan.routes[0].stops[0].startsAt).toBe(T0 + 1_800);
	});

	it('reports a free stop whose window cannot be met as unplaced, never as served late', async () => {
		const shortMorning = [{ opensAt: T0, closesAt: T0 + 150 }];

		const plan = await planner.plan(
			request(
				[van()],
				[
					stop('acme-store', east1, { timeWindows: shortMorning, serviceSeconds: 60 }),
					stop('marie-workshop', west1, { timeWindows: shortMorning, serviceSeconds: 60 })
				]
			),
			context()
		);

		expect(stopOrder(plan)).toEqual(['acme-store']);
		expect(plan.unplaced).toEqual([{ stopId: 'marie-workshop', reason: TripPlanReason.TIME_WINDOW }]);
		expect(plan.violations).toEqual([]);
	});

	it('serves a locked stop at its position even when its window has closed, and reports how late', async () => {
		const shortMorning = [{ opensAt: T0, closesAt: T0 + 150 }];

		const plan = await planner.plan(
			request(
				[van()],
				[
					stop('acme-store', east1, { timeWindows: shortMorning, serviceSeconds: 60 }),
					stop('marie-workshop', west1, {
						timeWindows: shortMorning,
						lock: { routeId: 'van-1', position: 1 }
					})
				]
			),
			context()
		);

		expect(stopOrder(plan)).toEqual(['acme-store', 'marie-workshop']);
		expect(plan.routes[0].stops[1]).toEqual({
			stopId: 'marie-workshop',
			arrivesAt: T0 + 172 + 223,
			waitSeconds: 0,
			startsAt: T0 + 395,
			departsAt: T0 + 395,
			locked: true
		});
		expect(plan.unplaced).toEqual([]);
		expect(plan.violations).toEqual([
			{
				reason: TripPlanReason.TIME_WINDOW,
				routeId: 'van-1',
				stopId: 'marie-workshop',
				excess: 245,
				dimension: null
			}
		]);
	});

	it('keeps a locked stop at its position and orders the free stops around it', async () => {
		const plan = await planner.plan(
			request(
				[van()],
				[stop('a', east1), stop('b', east2), stop('c', east3, { lock: { routeId: 'van-1', position: 0 } })]
			),
			context()
		);

		expect(stopOrder(plan)).toEqual(['c', 'b', 'a']);
		expect(plan.routes[0].stops.map((planned) => planned.locked)).toEqual([true, false, false]);
	});

	it('moves a locked stop up when fewer stops come before it', async () => {
		const plan = await planner.plan(
			request([van()], [stop('c', east3, { lock: { routeId: 'van-1', position: 5 } }), stop('a', east1)]),
			context()
		);

		expect(stopOrder(plan)).toEqual(['a', 'c']);
	});

	it('leaves out a free stop that does not fit what is left of the capacity', async () => {
		const plan = await planner.plan(
			request(
				[van({ capacity: { weightKg: 100 } })],
				[
					stop('a', east1, { load: { weightKg: 60 } }),
					stop('b', east2, { load: { weightKg: 50 } }),
					stop('c', east3, { load: { weightKg: 30, volumeM3: 2 } })
				]
			),
			context()
		);

		expect(stopOrder(plan)).toEqual(['a', 'c']);
		expect(plan.routes[0].load).toEqual({ weightKg: 90, volumeM3: 2 });
		expect(plan.unplaced).toEqual([{ stopId: 'b', reason: TripPlanReason.CAPACITY }]);
	});

	it('reports a locked stop that takes the route over its capacity', async () => {
		const plan = await planner.plan(
			request(
				[van({ capacity: { weightKg: 100 } })],
				[
					stop('a', east1, { load: { weightKg: 60 }, lock: { routeId: 'van-1', position: 0 } }),
					stop('b', east2, { load: { weightKg: 60 }, lock: { routeId: 'van-1', position: 1 } })
				]
			),
			context()
		);

		expect(stopOrder(plan)).toEqual(['a', 'b']);
		expect(plan.violations).toEqual([
			{ reason: TripPlanReason.CAPACITY, routeId: 'van-1', stopId: 'b', excess: 20, dimension: 'weightKg' }
		]);
	});

	it('keeps the capacity of a dimension named like an inherited property', async () => {
		const limit = { constructor: 10 };

		const free = await planner.plan(
			request([van({ capacity: limit })], [stop('a', east1, { load: { constructor: 12 } })]),
			context()
		);
		const locked = await planner.plan(
			request(
				[van({ capacity: limit })],
				[
					stop('a', east1, { load: { constructor: 6 }, lock: { routeId: 'van-1', position: 0 } }),
					stop('b', east2, { load: { constructor: 6 }, lock: { routeId: 'van-1', position: 1 } })
				]
			),
			context()
		);

		expect(free.unplaced).toEqual([{ stopId: 'a', reason: TripPlanReason.CAPACITY }]);
		expect(locked.routes[0].load).toEqual({ constructor: 12 });
		expect(locked.violations).toEqual([
			{ reason: TripPlanReason.CAPACITY, routeId: 'van-1', stopId: 'b', excess: 2, dimension: 'constructor' }
		]);
	});

	it('leaves out a free stop the route cannot serve and still be back by its return time', async () => {
		const plan = await planner.plan(
			request([van({ returnBy: T0 + 400 })], [stop('a', east1), stop('b', east2), stop('c', east3)]),
			context()
		);

		expect(stopOrder(plan)).toEqual(['a']);
		expect(plan.unplaced).toEqual([
			{ stopId: 'b', reason: TripPlanReason.ROUTE_HOURS },
			{ stopId: 'c', reason: TripPlanReason.ROUTE_HOURS }
		]);
	});

	it('reports a late return caused by a locked stop', async () => {
		const plan = await planner.plan(
			request([van({ returnBy: T0 + 400 })], [stop('c', east3, { lock: { routeId: 'van-1', position: 0 } })]),
			context()
		);

		expect(plan.routes[0].returnsAt).toBe(T0 + 668);
		expect(plan.violations).toEqual([
			{ reason: TripPlanReason.ROUTE_HOURS, routeId: 'van-1', stopId: null, excess: 268, dimension: null }
		]);
	});

	it('reports a stop without coordinates, and stops no route of the request can take', async () => {
		const withRoute = await planner.plan(
			request(
				[van()],
				[
					stop('a', east1),
					{ id: 'no-address' },
					stop('elsewhere', east2, { lock: { routeId: 'van-9', position: 0 } })
				]
			),
			context()
		);
		const withoutRoute = await planner.plan(request([], [stop('a', east1)]), context());

		expect(stopOrder(withRoute)).toEqual(['a']);
		expect(withRoute.unplaced).toEqual([
			{ stopId: 'no-address', reason: TripPlanReason.NO_LOCATION },
			{ stopId: 'elsewhere', reason: TripPlanReason.NO_ROUTE }
		]);
		expect(withoutRoute.unplaced).toEqual([{ stopId: 'a', reason: TripPlanReason.NO_ROUTE }]);
	});

	it('fills the routes in the order of the request and ends each where it should', async () => {
		const plan = await planner.plan(
			request(
				[van({ capacity: { weightKg: 100 } }), van({ id: 'van-2', capacity: { weightKg: 100 }, end: east3 })],
				[stop('a', east1, { load: { weightKg: 60 } }), stop('b', east2, { load: { weightKg: 60 } })]
			),
			context()
		);

		expect(stopOrder(plan, 0)).toEqual(['a']);
		expect(stopOrder(plan, 1)).toEqual(['b']);
		expect(plan.routes[1].legs[1]).toMatchObject({ fromStopId: 'b', toStopId: null, distanceMeters: 1_112 });
		expect(plan.unplaced).toEqual([]);
	});

	it('reports an unplaced stop with the reason the last route of the request left it out', async () => {
		const tooSmall = van({ capacity: { weightKg: 10 } });
		const backTooSoon = van({ id: 'van-2', returnBy: T0 + 100 });

		const plan = await planner.plan(
			request([tooSmall, backTooSoon], [stop('acme-store', east1, { load: { weightKg: 50 } })]),
			context()
		);
		const reversed = await planner.plan(
			request([backTooSoon, tooSmall], [stop('acme-store', east1, { load: { weightKg: 50 } })]),
			context()
		);

		expect(plan.unplaced).toEqual([{ stopId: 'acme-store', reason: TripPlanReason.ROUTE_HOURS }]);
		expect(reversed.unplaced).toEqual([{ stopId: 'acme-store', reason: TripPlanReason.CAPACITY }]);
	});

	it('refuses a request that lists a stop twice or a window that closes before it opens', async () => {
		await expect(planner.plan(request([van()], [stop('a', east1), stop('a', east2)]), context())).rejects.toThrow(
			RangeError
		);
		await expect(
			planner.plan(
				request([van()], [stop('a', east1, { timeWindows: [{ opensAt: T0 + 60, closesAt: T0 }] })]),
				context()
			)
		).rejects.toThrow(RangeError);
	});

	it('refuses a negative service time instead of planning a route that leaves a stop before reaching it', async () => {
		const travelTimes = new StraightLineTravelTimeProvider();
		const matrix = jest.spyOn(travelTimes, 'matrix');

		await expect(
			planner.plan(request([van()], [stop('acme-store', east1, { serviceSeconds: -600 })]), { travelTimes })
		).rejects.toThrow('Stop acme-store: serviceSeconds cannot be negative (got -600).');
		expect(matrix).not.toHaveBeenCalled();
	});

	it.each([
		['a fractional service time', [van()], [stop('a', east1, { serviceSeconds: 1.5 })]],
		['a service time that is not finite', [van()], [stop('a', east1, { serviceSeconds: Number.NaN })]],
		[
			'a fractional window time',
			[van()],
			[stop('a', east1, { timeWindows: [{ opensAt: T0, closesAt: T0 + 0.5 }] })]
		],
		['a departure that is not finite', [van({ departsAt: Number.POSITIVE_INFINITY })], [stop('a', east1)]],
		['a fractional return limit', [van({ returnBy: T0 + 0.5 })], [stop('a', east1)]]
	])('refuses %s', async (_case: string, routes: TripRoute[], stops: TripStop[]) => {
		await expect(planner.plan(request(routes, stops), context())).rejects.toThrow(RangeError);
	});

	it('adds decimal loads exactly, so 0.1 and 0.2 fill a capacity of 0.3', async () => {
		const plan = await planner.plan(
			request(
				[van({ capacity: { volumeM3: 0.3 } })],
				[stop('a', east1, { load: { volumeM3: 0.1 } }), stop('b', east2, { load: { volumeM3: 0.2 } })]
			),
			context()
		);

		expect(stopOrder(plan)).toEqual(['a', 'b']);
		expect(plan.unplaced).toEqual([]);
		expect(plan.routes[0].load).toEqual({ volumeM3: 0.3 });
	});

	it('reports the exact decimal excess of locked stops over capacity', async () => {
		const plan = await planner.plan(
			request(
				[van({ capacity: { volumeM3: 0.3 } })],
				[
					stop('a', east1, { load: { volumeM3: 0.2 }, lock: { routeId: 'van-1', position: 0 } }),
					stop('b', east2, { load: { volumeM3: 0.2 }, lock: { routeId: 'van-1', position: 1 } })
				]
			),
			context()
		);

		expect(plan.violations).toEqual([
			{ reason: TripPlanReason.CAPACITY, routeId: 'van-1', stopId: 'b', excess: 0.1, dimension: 'volumeM3' }
		]);
		expect(plan.routes[0].load).toEqual({ volumeM3: 0.4 });
	});

	it.each([
		[
			'more than 6 decimal places',
			{ volumeM3: 0.1234567 },
			'Stop acme-store: load.volumeM3 has more than 6 decimal places (got 0.1234567).'
		],
		[
			'more than the largest amount',
			{ weightKg: 1_000_000_001 },
			'Stop acme-store: load.weightKg cannot be more than 1000000000 (got 1000000001).'
		]
	])('refuses a load amount with %s', async (_case: string, load: Record<string, number>, message: string) => {
		await expect(planner.plan(request([van()], [stop('acme-store', east1, { load })]), context())).rejects.toThrow(
			message
		);
	});

	it('refuses a load that is not a number instead of letting the stop past the capacity', async () => {
		const travelTimes = new StraightLineTravelTimeProvider();
		const matrix = jest.spyOn(travelTimes, 'matrix');

		await expect(
			planner.plan(
				request(
					[van({ capacity: { weightKg: 100 } })],
					[stop('acme-store', east1, { load: { weightKg: Number.NaN } })]
				),
				{ travelTimes }
			)
		).rejects.toThrow('Stop acme-store: load.weightKg must be a finite number (got NaN).');
		expect(matrix).not.toHaveBeenCalled();
	});

	it.each([
		[
			'a negative load',
			[van()],
			[stop('acme-store', east1, { load: { weightKg: -5 } })],
			'Stop acme-store: load.weightKg cannot be negative (got -5).'
		],
		[
			'a capacity that is not finite',
			[van({ capacity: { volumeM3: Number.POSITIVE_INFINITY } })],
			[stop('acme-store', east1)],
			'Route van-1: capacity.volumeM3 must be a finite number (got Infinity).'
		],
		[
			'a negative capacity',
			[van({ capacity: { weightKg: -1 } })],
			[stop('acme-store', east1)],
			'Route van-1: capacity.weightKg cannot be negative (got -1).'
		]
	])('refuses %s', async (_case: string, routes: TripRoute[], stops: TripStop[], message: string) => {
		await expect(planner.plan(request(routes, stops), context())).rejects.toThrow(message);
	});

	it('accepts no service time and an empty return limit', async () => {
		const plan = await planner.plan(
			request([van({ returnBy: null })], [stop('a', east1, { serviceSeconds: 0 })]),
			context()
		);

		expect(stopOrder(plan)).toEqual(['a']);
	});

	it.each([
		[{ distanceMeters: 1_112, travelSeconds: -5 }, 'travelSeconds cannot be negative (got -5).'],
		[{ distanceMeters: 1_112, travelSeconds: 112.5 }, 'travelSeconds must be a whole number (got 112.5).'],
		[{ distanceMeters: -1, travelSeconds: 112 }, 'distanceMeters cannot be negative (got -1).']
	])('refuses travel from a provider that is not whole and positive: %o', async (estimate, message: string) => {
		const travelTimes = {
			key: 'acme-roads',
			matrix: async (points: readonly GeoPoint[]) => points.map(() => points.map(() => estimate))
		};

		await expect(planner.plan(request([van()], [stop('a', east1)]), { travelTimes })).rejects.toThrow(
			`Travel-time provider acme-roads: matrix[0][0].${message}`
		);
	});
});
