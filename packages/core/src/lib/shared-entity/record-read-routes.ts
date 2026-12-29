import { HttpException, Injectable, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { DiscoveryService } from '@nestjs/core';
import { PERMISSIONS_METADATA } from '@gauzy/constants';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';

type RouteHandler = (...args: unknown[]) => unknown;

/** The part of a CRUD service that names its record type and opens one record for the caller. */
interface IRecordReader {
	typeOrmRepository?: { metadata?: { name?: string } };
	findOneByIdString?(id: ID): Promise<unknown>;
	/** The read of the services whose by-id route decides per record (contacts, comments). */
	findReadableById?(id: ID): Promise<unknown>;
}

/** One route that opens a record by its id. */
interface IRecordReadRoute {
	/** Any one of them lets the caller in; none means every member. */
	permissions: PermissionsEnum[];
	service: IRecordReader;
}

const READ_ONE_PATHS: ReadonlySet<unknown> = new Set([':id', '/:id']);

/** Answers whether the caller may open one record, as the `GET :id` routes of the running API would. */
@Injectable()
export class RecordReadRoutes {
	private routesByType?: Map<string, IRecordReadRoute[]>;

	constructor(private readonly discovery: DiscoveryService) {}

	/**
	 * A route without a permission is no yes yet: its service still leaves out the rows that belong to somebody else
	 * (a notification, a personal setting), so the record is read the way the route reads it.
	 *
	 * @param type - The entity name, from the metadata.
	 * @param id - The record.
	 * @returns Whether one of the type's routes opens it; `undefined` for a type without such a route.
	 */
	async mayOpen(type: string, id: ID): Promise<boolean | undefined> {
		this.routesByType ??= this.readRoutes();
		const routes = this.routesByType.get(type);
		if (!routes) {
			return undefined;
		}
		for (const { permissions, service } of routes) {
			const isLetIn = permissions.length === 0 || RequestContext.hasAnyPermission(permissions);
			if (isLetIn && (await opensRecord(service, id))) {
				return true;
			}
		}
		return false;
	}

	private readRoutes(): Map<string, IRecordReadRoute[]> {
		const routesByType = new Map<string, IRecordReadRoute[]>();
		for (const { instance, metatype } of this.discovery.getControllers()) {
			const service = (instance as { crudService?: IRecordReader })?.crudService;
			const type = service?.typeOrmRepository?.metadata?.name;
			const handler = type && metatype ? readOneHandler(metatype.prototype) : undefined;
			if (!handler) {
				continue;
			}
			const permissions: PermissionsEnum[] =
				Reflect.getMetadata(PERMISSIONS_METADATA, handler) ??
				Reflect.getMetadata(PERMISSIONS_METADATA, metatype) ??
				[];
			routesByType.set(type, [...(routesByType.get(type) ?? []), { permissions, service }]);
		}
		return routesByType;
	}
}

/** Whether the service hands the record to the caller. A refusal or a miss is a no, any other failure is not an answer. */
async function opensRecord(service: IRecordReader, id: ID): Promise<boolean> {
	try {
		const record = service.findReadableById
			? await service.findReadableById(id)
			: await service.findOneByIdString(id);
		return !!record;
	} catch (error) {
		if (error instanceof HttpException && error.getStatus() < 500) {
			return false;
		}
		throw error;
	}
}

/** The handler Nest answers `GET :id` with: the first one from the class up, an overridden method left out. */
function readOneHandler(prototype: object): RouteHandler | undefined {
	const seen = new Set<string>();
	for (let current = prototype; current && current !== Object.prototype; current = Object.getPrototypeOf(current)) {
		for (const name of Object.getOwnPropertyNames(current)) {
			if (seen.has(name)) {
				continue;
			}
			seen.add(name);
			const handler: unknown = Object.getOwnPropertyDescriptor(current, name)?.value;
			if (typeof handler === 'function' && opensOneRecord(handler)) {
				return handler as RouteHandler;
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
