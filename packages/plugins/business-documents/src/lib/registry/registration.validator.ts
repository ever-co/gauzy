import {
	BusinessDocumentState,
	ChangeSetFieldKind,
	ChangeSetStore,
	DocumentCopyPart,
	DocumentEffectArea,
	DocumentLinkKind,
	DocumentMergePolicy,
	DocumentNaming,
	DocumentNumberOn,
	DocumentRollUp,
	DocumentToleranceMode,
	IBusinessDocumentAdapter,
	IBusinessDocumentTypeRegistration,
	TotalsStage
} from '@gauzy/contracts';
import { NUMBER_COUNTER_KEY_SEPARATOR, SERIES_KEY_BASE_MAX_LENGTH, numberPatternProblem } from '../numbering/pattern';

/**
 * What a registration must say before the engine takes it. Everything the engine reads later, in a user's request, is
 * checked here at start-up, so a wrong declaration stops the deployment instead of a confirmation.
 *
 * A type named by `sources`, `returns`, `linkStores` or `counterpart` is not looked up: its owner may register after
 * this one, or not be installed at all.
 */

/** The `<type>` of `document.<type>.<verb>`: one name, or names between dots (`accounting.manual_journal`). */
const TYPE_KEY_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;

/** The width of the columns that store a type key (`business_document.type`). */
const TYPE_KEY_MAX_LENGTH = 64;

const REQUIRED_ADAPTER_METHODS = ['snapshot', 'apply', 'perform'] as const;

const SOURCE_CHECKS = ['sameParty', 'sameCurrency', 'priceTolerance', 'notBeforeSource'] as const;

/** The parts of a registration that may be left out and hold members of their own. */
const OPTIONAL_PARTS = ['returns', 'changeSet', 'totals', 'recurrence', 'counterpart', 'background'] as const;

type Problems = string[];

/** Whether a value is a text that says something. */
function isStatedText(value: unknown): value is string {
	return typeof value === 'string' && value.trim() !== '';
}

function isLeftOut(value: unknown): value is undefined | null {
	return value === undefined || value === null;
}

/** A problem when a member is left out, or names none of an enum's values. */
function enumProblems(member: string, noun: string, value: unknown, values: Record<string, string>): Problems {
	if (isLeftOut(value)) {
		return [`${member} is missing`];
	}
	const isKnown = Object.values(values).some((known) => known === value);
	return isKnown ? [] : [`${member} names the unknown ${noun} "${String(value)}"`];
}

/** {@link enumProblems} for a member that may be left out. */
function optionalEnumProblems(member: string, noun: string, value: unknown, values: Record<string, string>): Problems {
	return isLeftOut(value) ? [] : enumProblems(member, noun, value, values);
}

function textProblems(member: string, value: unknown): Problems {
	return isStatedText(value) ? [] : [`${member} is missing`];
}

function flagProblems(member: string, value: unknown): Problems {
	return typeof value === 'boolean' ? [] : [`${member} is neither true nor false`];
}

/** {@link flagProblems} for a member that may be left out. */
function optionalFlagProblems(member: string, value: unknown): Problems {
	return isLeftOut(value) ? [] : flagProblems(member, value);
}

/** A problem when a part that may be left out holds something that has no members. */
function optionalPartProblems(member: string, value: unknown): Problems {
	return isLeftOut(value) || typeof value === 'object' ? [] : [`${member} is not an object`];
}

function listProblems(member: string, value: unknown): Problems {
	if (isLeftOut(value)) {
		return [`${member} is missing`];
	}
	return Array.isArray(value) ? [] : [`${member} is not a list`];
}

/** {@link listProblems} for a member that may be left out. */
function optionalListProblems(member: string, value: unknown): Problems {
	return isLeftOut(value) ? [] : listProblems(member, value);
}

/**
 * The items of a member that holds a list, and none for one that holds something else: {@link listProblems} names it, so
 * the checks of its items must not fail on it with a reason nobody can read.
 */
function itemsOf<T>(value: T[] | null | undefined): T[] {
	// A copy without holes: a place nobody filled is an item that is missing, and flatMap skips it in a sparse list.
	return Array.isArray(value) ? Array.from(value) : [];
}

/** A problem per item of a list that is no text. */
function textItemProblems(member: string, value: string[] | null | undefined): Problems {
	return itemsOf(value).flatMap((item, index) => textProblems(`${member}[${index}]`, item));
}

/** The values that appear more than once. */
function repeated(values: string[]): string[] {
	return [...new Set(values.filter((value, index) => values.indexOf(value) !== index))];
}

function typeKeyProblems(type: unknown): Problems {
	if (!isStatedText(type)) {
		return ['type is missing'];
	}
	if (!TYPE_KEY_PATTERN.test(type) || type.length > TYPE_KEY_MAX_LENGTH) {
		return [
			`type must be names of small letters, digits and underscores, each starting with a letter, with a dot between two names, and at most ${TYPE_KEY_MAX_LENGTH} characters long`
		];
	}
	return [];
}

function permissionProblems(registration: IBusinessDocumentTypeRegistration): Problems {
	const { permissions, amendable, closable } = registration;
	return [
		...textProblems('permissions.view', permissions?.view),
		...textProblems('permissions.create', permissions?.create),
		...textProblems('permissions.confirm', permissions?.confirm),
		...(amendable ? textProblems('permissions.amend of an amendable type', permissions?.amend) : []),
		...(closable ? textProblems('permissions.close of a closable type', permissions?.close) : [])
	];
}

function seriesKeyBaseProblems(seriesKeyBase: unknown): Problems {
	if (!isStatedText(seriesKeyBase)) {
		return ['numbering.seriesKeyBase is missing'];
	}
	if (seriesKeyBase.includes(NUMBER_COUNTER_KEY_SEPARATOR) || seriesKeyBase.length > SERIES_KEY_BASE_MAX_LENGTH) {
		return [
			`numbering.seriesKeyBase must be without "${NUMBER_COUNTER_KEY_SEPARATOR}" and at most ${SERIES_KEY_BASE_MAX_LENGTH} characters long`
		];
	}
	return [];
}

function numberingProblems({ numbering }: IBusinessDocumentTypeRegistration): Problems {
	if (!numbering) {
		return ['numbering is missing'];
	}
	const patternProblem = numberPatternProblem(numbering.defaultPattern);
	return [
		...seriesKeyBaseProblems(numbering.seriesKeyBase),
		...(patternProblem ? [`numbering.defaultPattern cannot number a document: ${patternProblem}`] : []),
		...enumProblems('numbering.numberOn', 'numbering moment', numbering.numberOn, DocumentNumberOn),
		...enumProblems('numbering.naming', 'naming', numbering.naming, DocumentNaming),
		...flagProblems('numbering.gapFreeAllowed', numbering.gapFreeAllowed)
	];
}

function stateProblems({ states }: IBusinessDocumentTypeRegistration): Problems {
	const declared = itemsOf(states);
	const keys = declared.map((state) => state?.key).filter(isStatedText);
	return [
		...optionalListProblems('states', states),
		...declared.flatMap((state, index) => [
			...textProblems(`states[${index}].key`, state?.key),
			...textProblems(`states[${index}].labelKey`, state?.labelKey),
			...enumProblems(`states[${index}].lifecycle`, 'lifecycle state', state?.lifecycle, BusinessDocumentState)
		]),
		...repeated(keys).map((key) => `states has "${key}" twice`)
	];
}

function sourceProblems({ sources }: IBusinessDocumentTypeRegistration): Problems {
	return [
		...optionalListProblems('sources', sources),
		...itemsOf(sources).flatMap((source, index) => {
			const at = `sources[${index}]`;
			return [
				...textProblems(`${at}.from`, source?.from),
				...enumProblems(`${at}.kind`, 'link kind', source?.kind, DocumentLinkKind),
				...optionalEnumProblems(`${at}.rollUp`, 'roll-up', source?.rollUp, DocumentRollUp),
				...flagProblems(`${at}.lineLevel`, source?.lineLevel),
				...optionalEnumProblems(`${at}.tolerance`, 'tolerance mode', source?.tolerance, DocumentToleranceMode),
				...optionalEnumProblems(`${at}.merge`, 'merge policy', source?.merge, DocumentMergePolicy),
				...optionalListProblems(`${at}.copy`, source?.copy),
				...itemsOf(source?.copy).flatMap((part) => enumProblems(`${at}.copy`, 'part', part, DocumentCopyPart)),
				...optionalFlagProblems(`${at}.bulk`, source?.bulk),
				...optionalPartProblems(`${at}.checks`, source?.checks),
				...SOURCE_CHECKS.flatMap((check) =>
					optionalFlagProblems(`${at}.checks.${check}`, source?.checks?.[check])
				)
			];
		})
	];
}

function returnProblems({ returns }: IBusinessDocumentTypeRegistration): Problems {
	if (!returns) {
		return [];
	}
	return [
		...listProblems('returns.of', returns.of),
		...textItemProblems('returns.of', returns.of),
		...flagProblems('returns.standalone', returns.standalone)
	];
}

function linkStoreProblems({ linkStores }: IBusinessDocumentTypeRegistration): Problems {
	return [
		...optionalListProblems('linkStores', linkStores),
		...itemsOf(linkStores).flatMap((store, index) => [
			...textProblems(`linkStores[${index}].from`, store?.from),
			...enumProblems(`linkStores[${index}].kind`, 'link kind', store?.kind, DocumentLinkKind)
		])
	];
}

function changeSetProblems({ changeSet }: IBusinessDocumentTypeRegistration): Problems {
	if (!changeSet) {
		return [];
	}
	return [
		...listProblems('changeSet.fields', changeSet.fields),
		...itemsOf(changeSet.fields).flatMap((field, index) => [
			...textProblems(`changeSet.fields[${index}].path`, field?.path),
			...textProblems(`changeSet.fields[${index}].labelKey`, field?.labelKey),
			...enumProblems(`changeSet.fields[${index}].kind`, 'field kind', field?.kind, ChangeSetFieldKind),
			...optionalFlagProblems(`changeSet.fields[${index}].accounting`, field?.accounting)
		]),
		...listProblems('changeSet.lineFields', changeSet.lineFields),
		...textItemProblems('changeSet.lineFields', changeSet.lineFields),
		...flagProblems('changeSet.addLines', changeSet.addLines),
		...flagProblems('changeSet.removeLines', changeSet.removeLines),
		...optionalEnumProblems('changeSet.store', 'store', changeSet.store, ChangeSetStore)
	];
}

function areaProblems({ totals, effects }: IBusinessDocumentTypeRegistration): Problems {
	return [
		...(totals ? listProblems('totals.stages', totals.stages) : []),
		...itemsOf(totals?.stages).flatMap((stage) => enumProblems('totals.stages', 'stage', stage, TotalsStage)),
		...optionalListProblems('effects', effects),
		...itemsOf(effects).flatMap((area) => enumProblems('effects', 'area', area, DocumentEffectArea))
	];
}

function recurrenceProblems({ recurrence }: IBusinessDocumentTypeRegistration): Problems {
	if (!recurrence) {
		return [];
	}
	const { dateFields, periodFields } = recurrence;
	const isPair = (fields: unknown) => Array.isArray(fields) && fields.length === 2 && fields.every(isStatedText);
	return [
		// A type that recurs moves at least one date.
		...(Array.isArray(dateFields) && dateFields.length === 0
			? ['recurrence.dateFields is empty']
			: listProblems('recurrence.dateFields', dateFields)),
		...textItemProblems('recurrence.dateFields', dateFields),
		...optionalListProblems('recurrence.periodFields', periodFields),
		...itemsOf(periodFields).flatMap((fields, index) =>
			isPair(fields) ? [] : [`recurrence.periodFields[${index}] is not a pair of fields`]
		)
	];
}

function backgroundProblems({ background }: IBusinessDocumentTypeRegistration): Problems {
	return (['confirm', 'cancel'] as const).flatMap((action) => {
		const rule = background?.[action];
		if (isLeftOut(rule) || rule === 'ALWAYS') {
			return [];
		}
		const isLineCount = Number.isSafeInteger(rule.aboveLines) && rule.aboveLines >= 0;
		return isLineCount ? [] : [`background.${action} is neither ALWAYS nor a number of lines`];
	});
}

/** The adapter methods the rest of a registration promises, each with the member that promises it. */
function promisedAdapterMethods(
	registration: IBusinessDocumentTypeRegistration
): [method: keyof IBusinessDocumentAdapter, promisedBy: string][] {
	const { sources, amendable, recurrence, changeSet, linkStores } = registration;
	const promised: [boolean, keyof IBusinessDocumentAdapter, string][] = [
		[itemsOf(sources).some((source) => source?.bulk), 'createFrom', 'a bulk conversion'],
		[amendable, 'copy', 'an amendable type'],
		[Boolean(recurrence), 'copy', 'a type that recurs'],
		[Boolean(changeSet), 'applyChangeSet', 'a type with change sets'],
		[changeSet?.store === ChangeSetStore.OWNER, 'proposeChangeSet', 'an owner that stores its change sets'],
		[itemsOf(linkStores).length > 0, 'link', 'an owner that stores its links']
	];
	return promised.filter(([isPromised]) => isPromised).map(([, method, promisedBy]) => [method, promisedBy]);
}

function adapterProblems(registration: IBusinessDocumentTypeRegistration): Problems {
	const { adapter } = registration;
	if (!adapter) {
		return ['adapter is missing'];
	}
	const lacks = (method: keyof IBusinessDocumentAdapter) => typeof adapter[method] !== 'function';
	return [
		...REQUIRED_ADAPTER_METHODS.filter(lacks).map((method) => `adapter.${method} is missing`),
		...promisedAdapterMethods(registration)
			.filter(([method]) => lacks(method))
			.map(([method, promisedBy]) => `adapter.${method} is missing, which ${promisedBy} needs`)
	];
}

/**
 * What is wrong with a registration on its own, each problem a phrase that names the member; empty when the engine can
 * take it. Whether its key is free is the registry's to say.
 *
 * @param registration The registration, as its owner declares it.
 */
export function registrationProblems(registration: IBusinessDocumentTypeRegistration): string[] {
	return [
		...typeKeyProblems(registration.type),
		...textProblems('owner', registration.owner),
		...textProblems('labelKey', registration.labelKey),
		...textProblems('route', registration.route),
		...permissionProblems(registration),
		...numberingProblems(registration),
		...flagProblems('hasLines', registration.hasLines),
		...flagProblems('amendable', registration.amendable),
		...flagProblems('closable', registration.closable),
		...flagProblems('holdable', registration.holdable),
		...optionalFlagProblems('preexisting', registration.preexisting),
		...optionalFlagProblems('postingType', registration.postingType),
		...OPTIONAL_PARTS.flatMap((part) => optionalPartProblems(part, registration[part])),
		...optionalListProblems('partyTypes', registration.partyTypes),
		...textItemProblems('partyTypes', registration.partyTypes),
		...optionalListProblems('referenceFields', registration.referenceFields),
		...textItemProblems('referenceFields', registration.referenceFields),
		...stateProblems(registration),
		...sourceProblems(registration),
		...returnProblems(registration),
		...linkStoreProblems(registration),
		...changeSetProblems(registration),
		...areaProblems(registration),
		...backgroundProblems(registration),
		...recurrenceProblems(registration),
		...(registration.counterpart ? textProblems('counterpart.type', registration.counterpart.type) : []),
		...adapterProblems(registration)
	];
}
