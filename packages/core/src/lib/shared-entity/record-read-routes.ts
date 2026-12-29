import { HttpException, Injectable, RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { DiscoveryService } from '@nestjs/core';
import { PERMISSIONS_METADATA, ROLES_METADATA } from '@gauzy/constants';
import { ID, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { RoleGuard } from '../shared/guards/role.guard';

type Handler = (...args: unknown[]) => unknown;
type ControllerClass = abstract new (...args: never[]) => unknown;

/** The part of a CRUD controller that names its record type. */
interface IRecordController {
	crudService?: {
		typeOrmRepository?: { metadata?: { name?: string } };
		findOneByIdString?(id: ID): Promise<unknown>;
	};
}

/** One route that opens a record by its id. */
interface IRecordReadRoute {
	/** Any one of them lets the caller in; none means every member. */
	permissions: PermissionsEnum[];
	/** Any one of them lets the caller in; none means every role. */
	roles: RolesEnum[];
	open(id: ID): Promise<unknown>;
}

const READ_ONE_PATHS: ReadonlySet<unknown> = new Set([':id', '/:id']);

/** Answers whether the caller may open one record, by asking the `GET :id` routes of the running API. */
@Injectable()
export class RecordReadRoutes {
	private routesByType?: Map<string, IRecordReadRoute[]>;

	constructor(private readonly discovery: DiscoveryService) {}

	/**
	 * The permission of a route is no yes yet: its handler still leaves out the records that are not the caller's to see
	 * (a colleague's notification, a broadcast to another team), so the handler itself is asked for the record.
	 *
	 * @param type - The entity name, from the metadata.
	 * @param id - The record.
	 * @returns Whether one of the type's routes opens it; `undefined` for a type without a route that can be asked.
	 */
	async mayOpen(type: string, id: ID): Promise<boolean | undefined> {
		this.routesByType ??= this.readRoutes();
		const routes = this.routesByType.get(type);
		if (!routes) {
			return undefined;
		}
		for (const route of routes) {
			if (isLetIn(route) && (await opensRecord(route, id))) {
				return true;
			}
		}
		return false;
	}

	private readRoutes(): Map<string, IRecordReadRoute[]> {
		const routesByType = new Map<string, IRecordReadRoute[]>();
		for (const { instance, metatype } of this.discovery.getControllers()) {
			const type = (instance as IRecordController)?.crudService?.typeOrmRepository?.metadata?.name;
			const route = type && metatype ? readRouteOf(instance, metatype as ControllerClass) : undefined;
			if (route) {
				routesByType.set(type, [...(routesByType.get(type) ?? []), route]);
			}
		}
		return routesByType;
	}
}

function isLetIn({ permissions, roles }: IRecordReadRoute): boolean {
	const hasPermission = permissions.length === 0 || RequestContext.hasAnyPermission(permissions);
	const hasRole = roles.length === 0 || RequestContext.hasRoles(roles);
	return hasPermission && hasRole;
}

/** Whether the route hands the record to the caller. A refusal or a miss is a no, any other failure is not an answer. */
async function opensRecord(route: IRecordReadRoute, id: ID): Promise<boolean> {
	try {
		return !!(await route.open(id));
	} catch (error) {
		if (error instanceof HttpException && error.getStatus() < 500) {
			return false;
		}
		throw error;
	}
}

/** The `GET :id` route of a controller; `undefined` when it has none, or one that needs more than the id. */
function readRouteOf(controller: IRecordController, metatype: ControllerClass): IRecordReadRoute | undefined {
	const name = readOneHandlerName(metatype.prototype as object);
	const argsOf = name ? argumentsOf(metatype, name) : undefined;
	if (!argsOf) {
		return undefined;
	}
	const handler = (controller as Record<string, Handler>)[name];
	const metadataOf = <T>(key: string): T[] =>
		Reflect.getMetadata(key, handler) ?? Reflect.getMetadata(key, metatype) ?? [];
	const guards = [metatype, handler].flatMap((target) => Reflect.getMetadata(GUARDS_METADATA, target) ?? []);
	return {
		permissions: metadataOf<PermissionsEnum>(PERMISSIONS_METADATA),
		roles: guards.includes(RoleGuard) ? metadataOf<RolesEnum>(ROLES_METADATA) : [],
		open: async (id) => {
			const answer = await handler.apply(controller, argsOf(id));
			// A few of these routes answer with a list, which is no refusal when it is empty.
			return isList(answer) ? await controller.crudService.findOneByIdString(id) : answer;
		}
	};
}

/** The method Nest answers `GET :id` with: the first one from the class up, an overridden method left out. */
function readOneHandlerName(prototype: object): string | undefined {
	const seen = new Set<string>();
	for (let current = prototype; current && current !== Object.prototype; current = Object.getPrototypeOf(current)) {
		for (const name of Object.getOwnPropertyNames(current)) {
			if (seen.has(name)) {
				continue;
			}
			seen.add(name);
			const handler: unknown = Object.getOwnPropertyDescriptor(current, name)?.value;
			if (typeof handler === 'function' && opensOneRecord(handler)) {
				return name;
			}
		}
	}
	return undefined;
}

function opensOneRecord(handler: object): boolean {
	const paths = [Reflect.getMetadata(PATH_METADATA, handler)].flat();
	const isGet = Reflect.getMetadata(METHOD_METADATA, handler) === RequestMethod.GET;
	return isGet && paths.some((path) => READ_ONE_PATHS.has(path));
}

/**
 * The arguments of a handler for a request with an id and an empty query; `undefined` for a handler that takes anything
 * else (the request itself, whose guard may have put the caller's limits on it).
 */
function argumentsOf(metatype: ControllerClass, name: string): ((id: ID) => unknown[]) | undefined {
	const parameters: Record<string, { index: number }> =
		Reflect.getMetadata(ROUTE_ARGS_METADATA, metatype, name) ?? {};
	const kinds: string[] = [];
	for (const [key, { index }] of Object.entries(parameters)) {
		kinds[index] = key.split(':')[0];
	}
	const idKind = String(RouteParamtypes.PARAM);
	const queryKind = String(RouteParamtypes.QUERY);
	const takesOnlyIdAndQuery = Array.from(kinds).every((kind) => kind === idKind || kind === queryKind);
	if (!kinds.includes(idKind) || !takesOnlyIdAndQuery) {
		return undefined;
	}
	return (id) => kinds.map((kind) => (kind === idKind ? id : {}));
}

function isList(answer: unknown): boolean {
	const { id, items } = (answer ?? {}) as { id?: unknown; items?: unknown };
	return Array.isArray(answer) || (!id && Array.isArray(items));
}
