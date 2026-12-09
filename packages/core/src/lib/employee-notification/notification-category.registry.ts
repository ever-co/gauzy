import { EmployeeNotificationTypeEnum, INotificationCategoryDeclaration } from '@gauzy/contracts';

/** Lower-case words joined by `.`, `_` or `-`: never one of the platform's kinds, which are capitalised. */
const CATEGORY_KEY = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;

/** The length of `employee_notification.category`. */
const CATEGORY_KEY_MAX_LENGTH = 64;

const PLATFORM_KINDS: readonly string[] = Object.values(EmployeeNotificationTypeEnum);

/** How a notice of a category is filed as an employee notification. */
export interface INotificationCategoryFiling {
	/** The platform kind it is filed as. */
	type: EmployeeNotificationTypeEnum;
	/** What `employee_notification.category` holds: the declared key, or null for a platform kind. */
	category: string | null;
}

const declared = new Map<string, INotificationCategoryDeclaration>();

/** Whether a category is one of the platform's own kinds. */
export function isPlatformNotificationKind(category: string): category is EmployeeNotificationTypeEnum {
	return PLATFORM_KINDS.includes(category);
}

/**
 * @param known The categories declared so far, those of the batch being declared included.
 * @throws Error when the declaration cannot be stored or would take over another package's category.
 */
function assertDeclarable(
	declaration: INotificationCategoryDeclaration,
	known: ReadonlyMap<string, INotificationCategoryDeclaration>
): void {
	const key = declaration?.key ?? '';
	const isWellFormed = CATEGORY_KEY.test(key);
	const fitsTheColumn = key.length <= CATEGORY_KEY_MAX_LENGTH;
	if (!isWellFormed || !fitsTheColumn) {
		throw new Error(
			`"${key}" is not a notification category key: use lower-case words joined by ".", "_" or "-", at most ${CATEGORY_KEY_MAX_LENGTH} characters.`
		);
	}
	if (!isPlatformNotificationKind(declaration.type)) {
		throw new Error(`The notification category "${key}" names no platform kind to be filed as.`);
	}
	if (!declaration.owner || !declaration.label) {
		throw new Error(`The notification category "${key}" needs its owner and its label.`);
	}
	const existing = known.get(key);
	const isTakenByAnother = existing !== undefined && existing.owner !== declaration.owner;
	if (isTakenByAnother) {
		throw new Error(
			`The notification category "${key}" is declared by ${existing.owner}, so ${declaration.owner} cannot declare it.`
		);
	}
}

/**
 * Declares the notification categories a package sends notices under. A package calls it from its bootstrap, so a
 * category exists exactly while the package that declares it is loaded.
 *
 * Declaring a category again under the same owner replaces it (a plugin loaded twice declares once); another owner
 * cannot take a key over. Nothing is declared when one of the declarations is refused.
 *
 * @throws Error when a declaration is malformed or its key belongs to another package.
 */
export function registerNotificationCategories(declarations: readonly INotificationCategoryDeclaration[]): void {
	const staged = new Map(declared);
	for (const declaration of declarations) {
		assertDeclarable(declaration, staged);
		staged.set(declaration.key, { ...declaration });
	}
	for (const declaration of declarations) {
		declared.set(declaration.key, staged.get(declaration.key));
	}
}

/** The categories the loaded packages declared, by key: copies, so a caller cannot change what is declared. */
export function registeredNotificationCategories(): INotificationCategoryDeclaration[] {
	const copies = [...declared.values()].map((declaration) => ({ ...declaration }));
	return copies.sort((left, right) => left.key.localeCompare(right.key));
}

/**
 * Removes a package's categories, for a package unloaded from a running process and for tests.
 *
 * @returns How many categories were removed.
 */
export function withdrawNotificationCategories(owner: string): number {
	let withdrawn = 0;
	for (const [key, declaration] of declared) {
		if (declaration.owner === owner) {
			declared.delete(key);
			withdrawn++;
		}
	}
	return withdrawn;
}

/**
 * How a notice of the category is filed: a platform kind as itself, a declared category as the kind its declaration
 * names, with its key in the category column.
 *
 * @throws Error when no loaded package declares the category.
 */
export function notificationCategoryFilingOf(category: string): INotificationCategoryFiling {
	if (isPlatformNotificationKind(category)) {
		return { type: category, category: null };
	}
	const declaration = declared.get(category);
	if (!declaration) {
		throw new Error(`No loaded package declares the notification category "${category}".`);
	}
	return { type: declaration.type, category: declaration.key };
}
