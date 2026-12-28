import { IDocumentRecordAction } from '@gauzy/contracts';
import { contentTypesOf, KeyedDeclarations } from './keyed-declarations';

/** The key travels in the path of the route that runs the action. */
const RECORD_ACTION_KEY_MAX_LENGTH = 64;

const recordActions = new KeyedDeclarations<IDocumentRecordAction>(
	'document record action',
	RECORD_ACTION_KEY_MAX_LENGTH
);

/**
 * The action as the registry keeps it; `create` stays that of the object the package registered.
 *
 * @throws Error when the action names no record type.
 */
function declarationOf(action: IDocumentRecordAction): IDocumentRecordAction {
	if (!action.recordType) {
		throw new Error(`The document record action "${action.key}" needs the type of the record it creates.`);
	}
	return {
		key: action.key,
		recordType: action.recordType,
		labelKey: action.labelKey,
		mimeTypes: contentTypesOf(`document record action "${action.key}"`, action.mimeTypes),
		create: action.create.bind(action)
	};
}

/**
 * Registers actions that create a record from a file, such as an expense from a receipt. A package calls it once, from
 * its plugin class.
 *
 * Nothing reads the actions until the drive asks for them, so registering one changes no route, column or response.
 *
 * @throws Error when an action is malformed or its key is taken; then none of the batch is registered.
 */
export function registerDocumentRecordActions(actions: readonly IDocumentRecordAction[]): void {
	recordActions.declare(actions.map(declarationOf));
}

/** The actions the loaded packages registered, in the order they were registered. */
export function registeredDocumentRecordActions(): IDocumentRecordAction[] {
	return recordActions.list();
}

/** The action of the key, or none when no loaded package registers it. */
export function documentRecordActionOf(key: string): IDocumentRecordAction | undefined {
	return recordActions.find(key);
}

/** Removes actions, for a package unloaded from a running process and for tests. */
export function withdrawDocumentRecordActions(keys: readonly string[]): void {
	recordActions.withdraw(keys);
}
