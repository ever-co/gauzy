import { ID } from './base-entity.model';

/** Who declares a record type. */
export enum RecordTypeOriginEnum {
	/** Declared by the platform core, keyed by its `BaseEntityEnum` value. */
	CORE = 'CORE',
	/** Declared by a loaded plugin in its own registration. */
	PLUGIN = 'PLUGIN',
	/** Created by a tenant without code and answered by the bound record type source. */
	CUSTOM = 'CUSTOM'
}

/** What a record of the type belongs to. */
export enum RecordTypeScopeEnum {
	/** One organization of the tenant. */
	ORGANIZATION = 'ORGANIZATION',
	/** The whole tenant. */
	TENANT = 'TENANT'
}

/** How a record type is named to a person. */
export interface IRecordTypeLabels {
	readonly singular: string;
	readonly plural: string;
}

/**
 * Who may view and edit the records of a type.
 *
 * Holding any one permission of a list is enough. An empty list means the type's own routes ask for no
 * permission beyond membership of the tenant, which is what those routes do today.
 */
export interface IRecordTypePermissions {
	readonly view: readonly string[];
	readonly edit: readonly string[];
}

/** The rights the permission matrix shows for a record type, one column each. */
export enum RecordTypeRightEnum {
	VIEW = 'VIEW',
	CREATE = 'CREATE',
	EDIT = 'EDIT',
	DELETE = 'DELETE',
	APPROVE = 'APPROVE',
	PRINT = 'PRINT',
	EXPORT = 'EXPORT',
	IMPORT = 'IMPORT',
	SHARE = 'SHARE'
}

/** A field of the type that references a master record, such as a warehouse or a department. */
export interface IRecordTypeMasterRef {
	readonly masterType: string;
	readonly path: string;
}

/**
 * Where access rules find what they match on a record of the type. Paths are field paths of the record; a type
 * without this part, or without `supportsRules`, takes no record rule and is read as it is today.
 */
export interface IRecordTypeAccess {
	/** The fields that hold the owning user. */
	readonly ownerPaths?: readonly string[];
	readonly assigneePaths?: readonly string[];
	readonly teamPaths?: readonly string[];
	readonly organizationPath?: string;
	readonly masterRefs?: readonly IRecordTypeMasterRef[];
	/** True only where every read of the type goes through the scoped queries. */
	readonly supportsRules?: boolean;
	/** The fields a public read-only link shows. */
	readonly publicFields?: readonly string[];
	/** The permissions each matrix column switches. */
	readonly rightPermissions?: Readonly<Partial<Record<RecordTypeRightEnum, readonly string[]>>>;
}

/** One kind of record, as the record type registry lists it. */
export interface IRecordType {
	/** The key every polymorphic `entity` column stores: a `BaseEntityEnum` value or a plugin's own key. */
	readonly key: string;
	readonly origin: RecordTypeOriginEnum;
	readonly labels: IRecordTypeLabels;
	readonly scope: RecordTypeScopeEnum;
	readonly permissions: IRecordTypePermissions;
	/** The ORM entity name of its records; absent for a custom type, whose records are custom records. */
	readonly entity?: string;
	/** The REST base path of its create (`POST`), update (`PUT :id`) and detail (`GET :id`) routes. */
	readonly apiPath?: string;
	/** The path of its detail page in the web app, where `:id` stands for the record. */
	readonly link?: string;
	/** The field that titles a record, for a type the search index does not declare. */
	readonly titleField?: string;
	/** The search index entity that declares its title and search fields. */
	readonly searchIndex?: string;
	/** The query schema resource that declares its filterable and sortable standard fields. */
	readonly querySchema?: string;
	/** Where access rules, shares and public links read the type; absent, the type is read as it is today. */
	readonly access?: IRecordTypeAccess;
}

/**
 * The source of the record types a tenant creates without code.
 *
 * The registry asks it only for a key that no code declares; with no source bound, such a key resolves
 * to nothing.
 */
export interface IRecordTypeSource {
	/** The tenant's record type of that key, or nothing when the tenant has none. */
	resolve(tenantId: ID, key: string): Promise<IRecordType | null | undefined>;
}

/**
 * One record of any record type: a core entity (`Task`, `OrganizationContact`, the `BaseEntityEnum` values) or a
 * type a plugin registers, named by its key.
 */
export interface IRecordRef {
	recordType: string;
	recordId: ID;
}
