/**
 * The kind of value an installation setting holds, which decides whether the console may show it.
 *
 * Only the kinds that cannot carry a credential are shown, and only once the value is checked to be of that kind:
 * a switch the reader computed, a number, a port, an address without its credentials, or one of a fixed set of
 * names. A secret is never shown, and any other kind is masked: the default is to mask.
 */
export enum InstallationValueKind {
	SWITCH = 'SWITCH',
	NUMBER = 'NUMBER',
	PORT = 'PORT',
	URL = 'URL',
	CHOICE = 'CHOICE',
	SECRET = 'SECRET'
}

/** What a response carries of a value: the value itself, or only whether one is set. */
export interface IPresentedValue {
	/** Whether the value is withheld; a withheld value says only whether it is set. */
	masked: boolean;
	isSet: boolean;
	value: boolean | number | string | null;
}

/** What is known of a value before it is presented. */
export interface IValueToPresent {
	/** The names the value is known by: its environment variable, its global setting, its key. */
	names: ReadonlyArray<string | null | undefined>;
	kind: InstallationValueKind;
	value: unknown;
	/** The names a value of kind `CHOICE` may take. */
	choices?: readonly string[];
}

/** The words of a name that say it holds a credential, whatever the kind of value it is declared with. */
const SECRET_NAME_WORDS: ReadonlySet<string> = new Set([
	'KEY',
	'KEYS',
	'SECRET',
	'SECRETS',
	'PASSWORD',
	'PASSWORDS',
	'PASSWD',
	'PASS',
	'PWD',
	'TOKEN',
	'TOKENS',
	'DSN',
	'PRIVATE',
	'CREDENTIAL',
	'CREDENTIALS',
	'SALT',
	'CERT',
	'CERTIFICATE',
	'SIGNATURE',
	'SIGNING',
	'CONNECTION',
	'COOKIE'
]);

const HIGHEST_PORT = 65_535;

/** The schemes an address the console shows may have: any other value could be a connection string. */
const WEB_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:']);

/**
 * The words of a name, upper-cased: `posthogKey` and `POSTHOG_KEY` both give `POSTHOG` and `KEY`.
 *
 * @param name A variable or setting name.
 */
function wordsOf(name: string): string[] {
	const spaced = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
	return spaced
		.split(/[^A-Za-z0-9]+/)
		.filter((word) => word.length > 0)
		.map((word) => word.toUpperCase());
}

/**
 * Whether a name says it holds a credential: one of its words is a key, a secret, a password, a token, a DSN, a
 * private key, a certificate or a connection string.
 *
 * @param name A variable or setting name; none says nothing.
 */
export function isSecretName(name: string | null | undefined): boolean {
	if (!name) {
		return false;
	}
	return wordsOf(name).some((word) => SECRET_NAME_WORDS.has(word));
}

function hasValue(value: unknown): boolean {
	const isMissing = value === undefined || value === null;
	return !isMissing && value !== '';
}

function hasNoCredentials(url: URL): boolean {
	const anonymous = url.username === '' && url.password === '';
	const plain = url.search === '' && url.hash === '';
	return anonymous && plain;
}

/**
 * A web address as the console may show it: without the user name, the password, the query and the fragment it may
 * hold, since any of them can carry a credential. A value that is not an `http` or `https` address is not shown at
 * all.
 *
 * @param value The configured address.
 * @returns The address without its credentials, or `null` when the value is not a web address.
 */
export function withoutCredentials(value: unknown): string | null {
	if (typeof value !== 'string') {
		return null;
	}
	const trimmed = value.trim();
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		return null;
	}
	if (!WEB_PROTOCOLS.has(url.protocol)) {
		return null;
	}
	if (hasNoCredentials(url)) {
		return trimmed;
	}
	url.username = '';
	url.password = '';
	url.search = '';
	url.hash = '';
	return url.toString();
}

function finiteNumber(value: unknown): number | null {
	const number = Number(value);
	const isNumeric = typeof value === 'number' || (typeof value === 'string' && value.trim() !== '');
	if (!isNumeric || !Number.isFinite(number)) {
		return null;
	}
	return number;
}

function portNumber(value: unknown): number | null {
	const number = finiteNumber(value);
	if (number === null) {
		return null;
	}
	const isWhole = Number.isInteger(number);
	const inRange = number > 0 && number <= HIGHEST_PORT;
	if (!isWhole || !inRange) {
		return null;
	}
	return number;
}

function choiceOf(value: unknown, choices: readonly string[] = []): string | null {
	if (typeof value !== 'string' || !choices.includes(value)) {
		return null;
	}
	return value;
}

/**
 * The value in the form the console may show, or `null` when its kind is not on the allow-list or the value is not
 * of its kind.
 */
function visibleValue(kind: InstallationValueKind, value: unknown, choices?: readonly string[]) {
	switch (kind) {
		case InstallationValueKind.NUMBER:
			return finiteNumber(value);
		case InstallationValueKind.PORT:
			return portNumber(value);
		case InstallationValueKind.URL:
			return withoutCredentials(value);
		case InstallationValueKind.CHOICE:
			return choiceOf(value, choices);
		default:
			return null;
	}
}

function masked(isSet: boolean): IPresentedValue {
	return { masked: true, isSet, value: null };
}

function shown(value: boolean | number | string | null): IPresentedValue {
	return { masked: false, isSet: value !== null, value };
}

/**
 * A value as a console response may carry it.
 *
 * A switch is shown when it is a boolean, which cannot hold a credential. Any other value is masked when one of its
 * names says it holds a credential or when it is declared a secret, and otherwise shown only when its kind is on the
 * allow-list (number, port, address without credentials, one of fixed names) and the value is of that kind: the
 * default is to mask.
 *
 * @param input The value, its kind and its names.
 * @returns The value, or only whether one is set.
 */
export function presentValue(input: IValueToPresent): IPresentedValue {
	const { names, kind, value, choices } = input;
	const isSet = hasValue(value);
	const isSwitch = kind === InstallationValueKind.SWITCH && typeof value === 'boolean';
	if (isSwitch) {
		return shown(value);
	}
	const namedSecret = names.some((name) => isSecretName(name));
	const isSecret = kind === InstallationValueKind.SECRET || namedSecret;
	if (isSecret) {
		return masked(isSet);
	}
	if (!isSet) {
		return shown(null);
	}
	const visible = visibleValue(kind, value, choices);
	if (visible === null) {
		return masked(true);
	}
	return shown(visible);
}
