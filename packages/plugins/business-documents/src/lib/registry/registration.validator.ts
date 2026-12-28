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
import { NUMBER_COUNTER_KEY_SEPARATOR, numberPatternProblem } from '../numbering/pattern';

/**
 * What a registration must say before the engine takes it. Everything the engine reads later, in a user's request, is
 * checked here at start-up, so a wrong declaration stops the deployment instead of a confirmation.
 *
 * A type named by `sources`, `returns`, `linkStores` or `counterpart` is not looked up: its owner may register after
 * this one, or not be installed at all.
 */

/** The `<type>` of `document.<type>.<verb>`: a dot in it would read as another verb. */
const TYPE_KEY_PATTERN = /^[a-z][a-z0-9_]*$/;

/** The width of the columns that store a type key (`business_document.type`). */
const TYPE_KEY_MAX_LENGTH = 64;

/** The width of `business_document_series.sequenceKeyBase`. */
const SERIES_KEY_BASE_MAX_LENGTH = 96;

const REQUIRED_ADAPTER_METHODS = ['snapshot', 'apply', 'perform'] as const;

type Problems = string[];

/** Whether a value is a text that says something. */
function isStatedText(value: unknown): value is string {
	return typeof value === 'string' && value.trim() !== '';
}

/** A problem when a member is left out, or names none of an enum's values. */
function enumProblems(member: string, noun: string, value: unknown, values: Record<string, string>): Problems {
	if (value === undefined || value === null) {
		return [`${member} is missing`];
	}
	const isKnown = Object.values(values).some((known) => known === value);
	return isKnown ? [] : [`${member} names the unknown ${noun} "${String(value)}"`];
}

/** {@link enumProblems} for a member that may be left out. */
function optionalEnumProblems(member: string, noun: string, value: unknown, values: Record<string, string>): Problems {
	return value === undefined ? [] : enumProblems(member, noun, value, values);
}

function textProblems(member: string, value: unknown): Problems {
	return isStatedText(value) ? [] : [`${member} is missing`];
}

function flagProblems(member: string, value: unknown): Problems {
	return typeof value === 'boolean' ? [] : [`${member} is neither true nor false`];
}

function listProblems(member: string, value: unknown): Problems {
	return Array.isArray(value) ? [] : [`${member} is missing`];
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
			`type starts with a small letter, holds small letters, digits and underscores, and is at most ${TYPE_KEY_MAX_LENGTH} characters long`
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
			`numbering.seriesKeyBase holds no "${NUMBER_COUNTER_KEY_SEPARATOR}" and is at most ${SERIES_KEY_BASE_MAX_LENGTH} characters long`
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

function stateProblems({ states = [] }: IBusinessDocumentTypeRegistration): Problems {
	return [
		...states.flatMap((state, index) => [
			...textProblems(`states[${index}].key`, state.key),
			...textProblems(`states[${index}].labelKey`, state.labelKey),
			...enumProblems(`states[${index}].lifecycle`, 'lifecycle state', state.lifecycle, BusinessDocumentState)
		]),
		...repeated(states.map((state) => state.key)).map((key) => `states has "${key}" twice`)
	];
}

function sourceProblems({ sources = [] }: IBusinessDocumentTypeRegistration): Problems {
	return sources.flatMap((source, index) => {
		const at = `sources[${index}]`;
		return [
			...textProblems(`${at}.from`, source.from),
			...enumProblems(`${at}.kind`, 'link kind', source.kind, DocumentLinkKind),
			...optionalEnumProblems(`${at}.rollUp`, 'roll-up', source.rollUp, DocumentRollUp),
			...flagProblems(`${at}.lineLevel`, source.lineLevel),
			...optionalEnumProblems(`${at}.tolerance`, 'tolerance mode', source.tolerance, DocumentToleranceMode),
			...optionalEnumProblems(`${at}.merge`, 'merge policy', source.merge, DocumentMergePolicy),
			...(source.copy ?? []).flatMap((part) => enumProblems(`${at}.copy`, 'part', part, DocumentCopyPart))
		];
	});
}

function returnProblems({ returns }: IBusinessDocumentTypeRegistration): Problems {
	if (!returns) {
		return [];
	}
	return [
		...listProblems('returns.of', returns.of),
		...(returns.of ?? []).flatMap((type) => textProblems('a type of returns.of', type)),
		...flagProblems('returns.standalone', returns.standalone)
	];
}

function linkStoreProblems({ linkStores = [] }: IBusinessDocumentTypeRegistration): Problems {
	return linkStores.flatMap((store, index) => [
		...textProblems(`linkStores[${index}].from`, store.from),
		...enumProblems(`linkStores[${index}].kind`, 'link kind', store.kind, DocumentLinkKind)
	]);
}

function changeSetProblems({ changeSet }: IBusinessDocumentTypeRegistration): Problems {
	if (!changeSet) {
		return [];
	}
	return [
		...listProblems('changeSet.fields', changeSet.fields),
		...listProblems('changeSet.lineFields', changeSet.lineFields),
		...(changeSet.fields ?? []).flatMap((field, index) => [
			...textProblems(`changeSet.fields[${index}].path`, field.path),
			...textProblems(`changeSet.fields[${index}].labelKey`, field.labelKey),
			...enumProblems(`changeSet.fields[${index}].kind`, 'field kind', field.kind, ChangeSetFieldKind)
		]),
		...flagProblems('changeSet.addLines', changeSet.addLines),
		...flagProblems('changeSet.removeLines', changeSet.removeLines),
		...optionalEnumProblems('changeSet.store', 'store', changeSet.store, ChangeSetStore)
	];
}

function areaProblems({ totals, effects = [] }: IBusinessDocumentTypeRegistration): Problems {
	return [
		...(totals?.stages ?? []).flatMap((stage) => enumProblems('totals.stages', 'stage', stage, TotalsStage)),
		...effects.flatMap((area) => enumProblems('effects', 'area', area, DocumentEffectArea))
	];
}

function backgroundProblems({ background }: IBusinessDocumentTypeRegistration): Problems {
	return (['confirm', 'cancel'] as const).flatMap((action) => {
		const rule = background?.[action];
		if (rule === undefined || rule === 'ALWAYS') {
			return [];
		}
		const isLineCount = Number.isSafeInteger(rule?.aboveLines) && rule.aboveLines >= 0;
		return isLineCount ? [] : [`background.${action} is neither ALWAYS nor a number of lines`];
	});
}

/** The adapter methods the rest of a registration promises, each with the member that promises it. */
function promisedAdapterMethods(
	registration: IBusinessDocumentTypeRegistration
): [method: keyof IBusinessDocumentAdapter, promisedBy: string][] {
	const { sources, amendable, recurrence, changeSet, linkStores } = registration;
	const promised: [boolean, keyof IBusinessDocumentAdapter, string][] = [
		[Boolean(sources?.some((source) => source.bulk)), 'createFrom', 'a bulk conversion'],
		[amendable, 'copy', 'an amendable type'],
		[Boolean(recurrence), 'copy', 'a type that recurs'],
		[Boolean(changeSet), 'applyChangeSet', 'a type with change sets'],
		[changeSet?.store === ChangeSetStore.OWNER, 'proposeChangeSet', 'an owner that stores its change sets'],
		[Boolean(linkStores?.length), 'link', 'an owner that stores its links']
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
	if (!registration) {
		return ['the registration is missing'];
	}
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
		...stateProblems(registration),
		...sourceProblems(registration),
		...returnProblems(registration),
		...linkStoreProblems(registration),
		...changeSetProblems(registration),
		...areaProblems(registration),
		...backgroundProblems(registration),
		...(registration.recurrence && !registration.recurrence.dateFields?.length
			? ['recurrence.dateFields is missing']
			: []),
		...(registration.counterpart ? textProblems('counterpart.type', registration.counterpart.type) : []),
		...adapterProblems(registration)
	];
}
