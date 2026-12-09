import { Injectable, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ID, IRecordType, IRecordTypeSource, RecordTypeOriginEnum } from '@gauzy/contracts';
import type { PluginSettingContribution } from '@gauzy/plugin';
import { CORE_RECORD_LIST_SOURCES } from './core-record-list-sources';
import { CORE_RECORD_TYPES } from './core-record-types';
import type { IRecordListSource } from './record-list-source';
import type { IRecordWriter } from './record-writer';

/**
 * The one list of record types: the kinds of record that fields, views, comments, links and reports hang on.
 *
 * Core and every loaded plugin declare their types in code; a tenant's own types come from the source a package binds
 * to {@link RECORD_TYPE_SOURCE}. The code declarations are a plain module-level list rather than a Nest provider so
 * that a validator, a seed or a build step reads the same list as a request does. Nothing reads the registry unless a
 * feature asks it, so declaring a type changes no route, column or response.
 */

/** The token a package binds its source of tenant-created record types to. */
export const RECORD_TYPE_SOURCE = 'RECORD_TYPE_SOURCE';

/** The prefix of the tokens a package binds a record type's writer to: one token per record type. */
export const RECORD_WRITER_TOKEN_PREFIX = 'RECORD_WRITER:';

/**
 * The token a package binds the writer of one record type to.
 *
 * @param key The record type key.
 * @returns `RECORD_WRITER:<key>`.
 */
export function recordWriterToken(key: string): string {
	return `${RECORD_WRITER_TOKEN_PREFIX}${key}`;
}

/** A plugin's record type as the plugin registers it; the registry records it as a plugin type. */
export type RecordTypeDeclaration = Omit<IRecordType, 'origin'>;

/** A key declared in code is spelled as `BaseEntityEnum` spells its values. */
const RECORD_TYPE_KEY_PATTERN = /^[A-Z][A-Za-z0-9]*$/;

/** The width of the `recordType` columns that store a key. */
const RECORD_TYPE_KEY_MAX_LENGTH = 64;

/** The prefix of the setting family that holds per-type settings: one setting per record type. */
export const RECORD_TYPE_SETTING_PREFIX = 'recordType.';

/** The record types declared in code: core first, then each loaded plugin's in registration order. */
const declaredRecordTypes = new Map<string, IRecordType>();

/** The list sources of the record types declared in code, by type key. */
const declaredListSources = new Map<string, IRecordListSource>();

/** Whether a value can be the key of a record type declared in code. */
function isRecordTypeKey(key: unknown): key is string {
	if (typeof key !== 'string') {
		return false;
	}
	if (key.length > RECORD_TYPE_KEY_MAX_LENGTH) {
		return false;
	}
	return RECORD_TYPE_KEY_PATTERN.test(key);
}

/**
 * Adds one record type to the code declarations.
 *
 * @throws Error when the key is malformed, or already declared by core or another plugin: two declarations of one
 *   type would give two answers to who may view it, so the second one fails at boot instead of replacing the first.
 */
function declareRecordType(recordType: IRecordType): void {
	if (!isRecordTypeKey(recordType.key)) {
		throw new Error(
			`"${String(recordType.key)}" is not a record type key: it starts with a capital letter, holds letters and digits only and is at most ${RECORD_TYPE_KEY_MAX_LENGTH} characters long.`
		);
	}
	if (declaredRecordTypes.has(recordType.key)) {
		throw new Error(`Record type "${recordType.key}" is declared twice`);
	}
	declaredRecordTypes.set(recordType.key, recordType);
}

CORE_RECORD_TYPES.forEach(declareRecordType);

/**
 * Adds the list source of a record type declared in code.
 *
 * @throws Error when the type is not declared or names no query schema, when the source states no read scope (a list
 *   without one would answer every record of the type to every reader), or when the type already has one.
 */
function declareListSource(source: IRecordListSource): void {
	const recordType = declaredRecordTypes.get(source.recordType);
	if (!recordType) {
		throw new Error(`Record type "${source.recordType}" is not declared, so it cannot have a list source`);
	}
	if (typeof source.readScope !== 'function') {
		throw new Error(
			`The list source of "${source.recordType}" states no read scope: without one, its list would show every record to every reader.`
		);
	}
	if (!recordType.querySchema) {
		throw new Error(
			`Record type "${source.recordType}" names no query schema, so a list of it could not be filtered or sorted`
		);
	}
	if (declaredListSources.has(source.recordType)) {
		throw new Error(`Record type "${source.recordType}" has two list sources`);
	}
	declaredListSources.set(source.recordType, source);
}

CORE_RECORD_LIST_SOURCES.forEach(declareListSource);

/**
 * Registers the record types a loaded plugin owns. A plugin calls it once, from its plugin class.
 *
 * @param declarations The plugin's types.
 * @throws Error when a key is malformed or already declared.
 */
export function registerRecordTypes(declarations: readonly RecordTypeDeclaration[]): void {
	for (const declaration of declarations) {
		declareRecordType({ ...declaration, origin: RecordTypeOriginEnum.PLUGIN });
	}
}

/**
 * Registers the list sources of record types a loaded plugin owns. A plugin calls it once, from its plugin class,
 * after it registered the types.
 *
 * @param sources The list sources.
 * @throws Error when a type is not declared or names no query schema, when a source states no read scope, or when a
 *   type already has one.
 */
export function registerRecordListSources(sources: readonly IRecordListSource[]): void {
	for (const source of sources) {
		declareListSource(source);
	}
}

/**
 * A record type declared in code, read without the registry's provider.
 *
 * @param key The record type key.
 * @returns The type, or `undefined` when no code declares it.
 */
export function declaredRecordType(key: string): IRecordType | undefined {
	return declaredRecordTypes.get(key);
}

/**
 * Whether a value is the key of a record type declared in code.
 *
 * @param value A stored or stated record type.
 */
export function isRegisteredRecordTypeKey(value: unknown): boolean {
	if (typeof value !== 'string') {
		return false;
	}
	return declaredRecordTypes.has(value);
}

/**
 * The name of a record type's setting in the settings store.
 *
 * @param key The record type key.
 * @returns `recordType.<key>`.
 */
export function recordTypeSettingName(key: string): string {
	return `${RECORD_TYPE_SETTING_PREFIX}${key}`;
}

/**
 * The declaration of a record type's setting.
 *
 * One JSON object per type, resolved per organization and falling back to the tenant's. Each section of it (`form`,
 * `views`) belongs to the feature that reads it, and a section that is absent means that feature's defaults.
 *
 * @param recordType The record type.
 */
export function recordTypeSettingDeclaration(recordType: IRecordType): PluginSettingContribution {
	return {
		key: recordTypeSettingName(recordType.key),
		type: 'json',
		default: {},
		scope: 'ORGANIZATION',
		description: `Settings of the ${recordType.labels.plural} record type.`
	};
}

/**
 * The registry as a request reads it: the code declarations, and the bound source for a tenant's own types.
 */
@Injectable()
export class RecordTypeRegistry {
	/** The bound source, looked up once: `null` once the lookup has found none. */
	private source: IRecordTypeSource | null | undefined;

	constructor(@Optional() private readonly moduleRef?: ModuleRef) {}

	/** Every record type declared in code: core first, then each loaded plugin's. */
	list(): IRecordType[] {
		return [...declaredRecordTypes.values()];
	}

	/**
	 * A record type declared in code.
	 *
	 * @param key The record type key.
	 * @returns The type, or `undefined` when no code declares it.
	 */
	get(key: string): IRecordType | undefined {
		return declaredRecordType(key);
	}

	/**
	 * Whether code declares a record type.
	 *
	 * @param key The record type key.
	 */
	has(key: string): boolean {
		return declaredRecordTypes.has(key);
	}

	/**
	 * A record type as a tenant sees it: declared in code, or else created by the tenant and answered by the bound
	 * source. A key declared in code is never asked of the source.
	 *
	 * @param tenantId The tenant.
	 * @param key The record type key.
	 * @returns The type, or `undefined` when neither the code nor the source knows it.
	 */
	async resolve(tenantId: ID, key: string): Promise<IRecordType | undefined> {
		const declared = this.get(key);
		if (declared) {
			return declared;
		}
		const source = this.boundSource();
		if (!source) {
			return undefined;
		}
		const resolved = await source.resolve(tenantId, key);
		return resolved ?? undefined;
	}

	/**
	 * The list source of a record type declared in code.
	 *
	 * @param key The record type key.
	 * @returns The source, or `undefined` when the type has no shared list.
	 */
	listSource(key: string): IRecordListSource | undefined {
		return declaredListSources.get(key);
	}

	/**
	 * The writer of a record type: its own update path, for a write that does not come through its routes.
	 *
	 * @param key The record type key.
	 * @returns The writer the application binds to {@link recordWriterToken}, or `undefined` when none is bound.
	 */
	writer(key: string): IRecordWriter | undefined {
		return this.lookUp<IRecordWriter>(recordWriterToken(key)) ?? undefined;
	}

	/** The setting declaration of every record type declared in code. */
	settingDeclarations(): PluginSettingContribution[] {
		return this.list().map(recordTypeSettingDeclaration);
	}

	/** The source bound to {@link RECORD_TYPE_SOURCE}, or `undefined` when no package binds one. */
	private boundSource(): IRecordTypeSource | undefined {
		if (this.source === undefined) {
			this.source = this.lookUpSource();
		}
		return this.source ?? undefined;
	}

	/** Finds the bound source anywhere in the application. */
	private lookUpSource(): IRecordTypeSource | null {
		return this.lookUp<IRecordTypeSource>(RECORD_TYPE_SOURCE);
	}

	/**
	 * Finds a provider bound to a token anywhere in the application.
	 *
	 * The lookup is not strict because the provider lives in the module of the package that binds it, which this
	 * module does not import.
	 */
	private lookUp<T>(token: string): T | null {
		if (!this.moduleRef) {
			return null;
		}
		try {
			return this.moduleRef.get<T>(token, { strict: false }) ?? null;
		} catch {
			return null;
		}
	}
}
