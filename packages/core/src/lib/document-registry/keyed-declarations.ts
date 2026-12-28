/** Lower-case words joined by `.`, `_` or `-`. */
const DECLARATION_KEY = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;

/** A content type such as `image/png`; `image/*` stands for every image. */
const CONTENT_TYPE = /^[a-z]+\/(?:\*|[a-z0-9][a-z0-9.+-]*)$/;

/**
 * Declarations that packages make in code, each under a key of its own.
 *
 * They are kept in a plain object rather than in a Nest provider, so a seed or a job reads the same list as a request
 * does. An entry is frozen: whoever reads the list cannot change what another package declared.
 */
export class KeyedDeclarations<T extends { readonly key: string }> {
	private readonly declared = new Map<string, T>();

	/**
	 * @param subject What is declared, for the messages, such as `document file kind`.
	 * @param maxKeyLength The most characters a key may have.
	 */
	constructor(
		private readonly subject: string,
		private readonly maxKeyLength: number
	) {}

	/**
	 * Declares a batch, all of it or, when one declaration is refused, nothing.
	 *
	 * @throws Error when a key is malformed or taken: a second declaration under one key would leave it open which of
	 *   the two answers, so it fails at boot instead of replacing the first.
	 */
	declare(declarations: readonly T[]): void {
		const batch = new Map<string, T>();
		for (const declaration of declarations) {
			this.assertKey(declaration.key);
			if (this.declared.has(declaration.key) || batch.has(declaration.key)) {
				throw new Error(`The ${this.subject} "${declaration.key}" is declared twice.`);
			}
			batch.set(declaration.key, Object.freeze({ ...declaration }));
		}
		batch.forEach((declaration, key) => this.declared.set(key, declaration));
	}

	/** Every declaration, in the order they were made. */
	list(): T[] {
		return [...this.declared.values()];
	}

	find(key: string): T | undefined {
		return this.declared.get(key);
	}

	/** Removes declarations, for a package unloaded from a running process and for tests. */
	withdraw(keys: readonly string[]): void {
		keys.forEach((key) => this.declared.delete(key));
	}

	private assertKey(key: string): void {
		const isWellFormed = typeof key === 'string' && DECLARATION_KEY.test(key);
		if (!isWellFormed || key.length > this.maxKeyLength) {
			throw new Error(
				`"${String(key)}" is not the key of a ${this.subject}: use lower-case words joined by ".", "_" or "-", at most ${this.maxKeyLength} characters.`
			);
		}
	}
}

/**
 * The content types of a declaration, as a list nobody can change.
 *
 * @throws Error when one is malformed: it would never match a file.
 */
export function contentTypesOf(owner: string, contentTypes: readonly string[]): readonly string[] {
	const malformed = contentTypes.find((contentType) => !CONTENT_TYPE.test(contentType));
	if (malformed !== undefined) {
		throw new Error(`The ${owner} names "${malformed}", which is not a lower-case content type.`);
	}
	return Object.freeze([...contentTypes]);
}
