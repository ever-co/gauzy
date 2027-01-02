import { LanguagesEnum } from '@gauzy/contracts';

/** A value of an attribute, as far as an option of an item follows it. */
export interface IFollowedValue {
	value: string;
	abbreviation?: string | null;
	translations?: Array<{ languageCode: string; value: string }>;
}

/** An option of an item, as far as it follows a value. */
export interface IFollowingOption {
	name: string;
	code?: string | null;
	translations?: Array<{ languageCode: string; name: string }>;
}

function sameWord(left: string, right: string): boolean {
	return left.trim().toLowerCase() === right.trim().toLowerCase();
}

/** Whether an option a person typed in says the same as a value: by its name, or by its code. */
export function isTheValue(option: IFollowingOption, value: IFollowedValue): boolean {
	return (
		sameWord(option.name, value.value) ||
		(!!option.code && !!value.abbreviation && sameWord(option.code, value.abbreviation))
	);
}

/**
 * The name an option has in each language once it follows a value.
 *
 * The value's own translations win. In a language the value has none for, an option that carried its plain name there
 * carries the value; a word a person translated stays while the option keeps its name, and goes with a name it no
 * longer translates. New variants are matched to options by these names, so one of them is always the value itself: in
 * English when no language says it, as the item form does for a language nobody chose.
 */
export function wordsOfOption(value: IFollowedValue, option?: IFollowingOption): Map<string, string> {
	const words = new Map((value.translations ?? []).map((row) => [row.languageCode, row.value]));

	for (const { languageCode, name } of option?.translations ?? []) {
		if (words.has(languageCode)) {
			continue;
		}
		if (sameWord(name, option.name)) {
			words.set(languageCode, value.value);
		} else if (sameWord(option.name, value.value)) {
			words.set(languageCode, name);
		}
	}

	if (!words.has(LanguagesEnum.ENGLISH) && ![...words.values()].includes(value.value)) {
		words.set(LanguagesEnum.ENGLISH, value.value);
	}
	return words;
}
