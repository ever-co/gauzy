import { Injectable, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { DiscoveryService } from '@nestjs/core';
import { PERMISSIONS_METADATA } from '@gauzy/constants';
import { PermissionsEnum } from '@gauzy/contracts';

type RouteHandler = (...args: unknown[]) => unknown;

/** The part of a CRUD controller that names the record type it serves. */
interface ICrudControllerParts {
	crudService?: { typeOrmRepository?: { metadata?: { name?: string } } };
}

const READ_ONE_PATHS: ReadonlySet<unknown> = new Set([':id', '/:id']);

/** What the route that opens one record (`GET :id`) of each type asks for, read off the controllers of the running API. */
@Injectable()
export class RecordReadRoutes {
	private permissionsByType?: Map<string, PermissionsEnum[]>;

	constructor(private readonly discovery: DiscoveryService) {}

	/**
	 * @param type - The entity name, from the metadata.
	 * @returns The permissions, any one of which opens a record; an empty list when every member may open it;
	 * `undefined` for a type no controller opens.
	 */
	permissionsOf(type: string): PermissionsEnum[] | undefined {
		this.permissionsByType ??= this.readPermissions();
		return this.permissionsByType.get(type);
	}

	private readPermissions(): Map<string, PermissionsEnum[]> {
		const permissionsByType = new Map<string, PermissionsEnum[]>();
		for (const { instance, metatype } of this.discovery.getControllers()) {
			const type = (instance as ICrudControllerParts)?.crudService?.typeOrmRepository?.metadata?.name;
			const handler = type && metatype ? readOneHandler(metatype.prototype) : undefined;
			if (!handler) {
				continue;
			}
			const permissions: PermissionsEnum[] =
				Reflect.getMetadata(PERMISSIONS_METADATA, handler) ??
				Reflect.getMetadata(PERMISSIONS_METADATA, metatype) ??
				[];
			permissionsByType.set(type, eitherOf(permissionsByType.get(type), permissions));
		}
		return permissionsByType;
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

/** A type two controllers open is open to whoever one of them lets in. */
function eitherOf(known: PermissionsEnum[] | undefined, added: PermissionsEnum[]): PermissionsEnum[] {
	if (!known) {
		return added;
	}
	const isOpen = known.length === 0 || added.length === 0;
	return isOpen ? [] : [...known, ...added];
}
