import { IDocumentFileKind } from '@gauzy/contracts';
import { contentTypesOf, KeyedDeclarations } from './keyed-declarations';

/** The width of `document.editorKind`, which holds the key of a file's kind. */
const FILE_KIND_KEY_MAX_LENGTH = 32;

/** An extension as a file name ends with it, in lower case and without its dot. */
const EXTENSION = /^[a-z0-9]+$/;

const fileKinds = new KeyedDeclarations<IDocumentFileKind>('document file kind', FILE_KIND_KEY_MAX_LENGTH);

/** @throws Error when an extension is malformed: it would never match a file. */
function extensionsOf(kind: IDocumentFileKind): readonly string[] {
	const malformed = kind.extensions.find((extension) => !EXTENSION.test(extension));
	if (malformed !== undefined) {
		throw new Error(
			`The document file kind "${kind.key}" names "${malformed}": give extensions in lower case without the dot.`
		);
	}
	return Object.freeze([...kind.extensions]);
}

/**
 * The kind as the registry keeps it. Its functions stay those of the object the package registered, so a package may
 * register an instance of a class.
 *
 * @throws Error when the kind cannot do what it says.
 */
function declarationOf(kind: IDocumentFileKind): IDocumentFileKind {
	if (kind.canCreate && !kind.createBlank) {
		throw new Error(`The document file kind "${kind.key}" can be created, so it needs createBlank.`);
	}
	if (!kind.openRoute.startsWith('/') || !kind.openRoute.split('/').includes(':id')) {
		throw new Error(
			`The document file kind "${kind.key}" needs a route that opens one document, such as "/pages/sheets/:id".`
		);
	}
	return {
		key: kind.key,
		labelKey: kind.labelKey,
		icon: kind.icon,
		mimeTypes: contentTypesOf(`document file kind "${kind.key}"`, kind.mimeTypes),
		extensions: extensionsOf(kind),
		canCreate: kind.canCreate,
		createBlank: kind.createBlank?.bind(kind),
		render: kind.render?.bind(kind),
		extractText: kind.extractText?.bind(kind),
		thumbnail: kind.thumbnail?.bind(kind),
		openRoute: kind.openRoute,
		live: kind.live,
		maxStateBytes: kind.maxStateBytes
	};
}

/**
 * Registers the kinds of file an editor app opens. A package calls it once, from its plugin class.
 *
 * Nothing reads the kinds until the drive asks for them, so registering one changes no route, column or response, and
 * it does no harm where the Documents hub is not loaded.
 *
 * @throws Error when a kind is malformed or its key is taken; then none of the batch is registered.
 */
export function registerDocumentFileKinds(kinds: readonly IDocumentFileKind[]): void {
	fileKinds.declare(kinds.map(declarationOf));
}

/** The kinds of file the loaded packages registered, in the order they were registered. */
export function registeredDocumentFileKinds(): IDocumentFileKind[] {
	return fileKinds.list();
}

/**
 * @param key The `editorKind` of a file.
 * @returns The kind, or none when no loaded package registers it: the file then stays an ordinary download.
 */
export function documentFileKindOf(key: string): IDocumentFileKind | undefined {
	return fileKinds.find(key);
}

/** Removes kinds, for a package unloaded from a running process and for tests. */
export function withdrawDocumentFileKinds(keys: readonly string[]): void {
	fileKinds.withdraw(keys);
}
