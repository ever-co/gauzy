/**
 * The top-level sections of the app the assistant may open. `auth` and `sign-in` are left out: their pages sign a
 * person in or out from the address alone (`/sign-in/success?jwt=…`), and the assistant opens pages without asking.
 */
const OPENABLE_SECTIONS = new Set([
	'pages',
	'ai-chat',
	'downloads',
	'legal',
	'onboarding',
	'server-down',
	'share'
]);

/** Whether the assistant may open this in-app path, read the way the router reads it (encoded letters included). */
export function mayAssistantOpen(path: unknown): boolean {
	if (typeof path !== 'string') {
		return false;
	}
	let pathname: string;
	try {
		pathname = decodeURIComponent(new URL(path, 'https://local.invalid').pathname);
	} catch {
		return false;
	}
	const segments = pathname.split('/').filter(Boolean);
	if (segments.length === 0) {
		return true;
	}
	return OPENABLE_SECTIONS.has(segments[0]) && !segments.includes('..');
}

interface IFieldValue {
	type: string;
	value: string;
}

interface IPageForms<Field extends IFieldValue> {
	forms: { fields: Field[] }[];
}

const HIDDEN_VALUE = '(hidden)';

/** What the assistant reads of a page: every field, without what is typed in a password field. */
export function withoutPasswordValues<Field extends IFieldValue, Page extends IPageForms<Field>>(page: Page): Page {
	const hidePassword = (field: Field): Field => {
		const holdsPassword = field.type === 'password' && field.value !== '';
		return holdsPassword ? { ...field, value: HIDDEN_VALUE } : field;
	};
	const forms = page.forms.map((form) => ({ ...form, fields: form.fields.map(hidePassword) }));
	return { ...page, forms };
}
