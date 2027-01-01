import { LanguagesEnum } from '@gauzy/contracts';
import { applyPluginTranslations } from '@gauzy/plugin-ui';

type Texts = { [key: string]: string | Texts };

const LANGUAGES = Object.values(LanguagesEnum);
const TRANSLATED = LANGUAGES.filter((language) => language !== LanguagesEnum.ENGLISH);

/** The same word in some languages, or a name. */
const MAY_READ_AS_ENGLISH = ['TITLE', 'CONNECTION', 'LICENCE', 'PLAN'];

function fileOf(language: string): Texts {
	return jest.requireActual<Texts>(`../i18n/${language}.json`);
}

// The app's bundler gives a JSON file as its default export. This project's spec build has no `esModuleInterop`,
// so without this the plugin's own imports would be empty here.
for (const language of LANGUAGES) {
	jest.doMock(`../i18n/${language}.json`, () => ({ __esModule: true, default: fileOf(language) }));
}
const { EVER_CONNECT_TRANSLATIONS } = jest.requireActual<typeof import('./ever-connect-ui.translations')>(
	'./ever-connect-ui.translations'
);

/** What the pages of this plugin find once the app runs in a language. */
function shownIn(current: string): Texts {
	// A plugin adds its texts to a language once the app has loaded its own.
	const shown: Record<string, Texts> = { [current]: { MENU: 'the texts of the app' } };
	const translate = {
		getCurrentLang: () => current,
		getFallbackLang: () => LanguagesEnum.ENGLISH,
		getTranslations: (language: string) => shown[language],
		setTranslation: (language: string, texts: Texts) => {
			shown[language] = { ...shown[language], ...texts };
		},
		onLangChange: { subscribe: () => undefined }
	};
	applyPluginTranslations(
		{ translationNamespace: 'EVER_CONNECT', translations: EVER_CONNECT_TRANSLATIONS },
		translate as unknown as Parameters<typeof applyPluginTranslations>[1]
	);
	return shown[current]['EVER_CONNECT'] as Texts;
}

/** `{ A: { B: 'x' } }` as `{ 'A.B': 'x' }`. */
function flat(texts: Texts, prefix = ''): Record<string, string> {
	return Object.entries(texts).reduce<Record<string, string>>((all, [key, value]) => {
		const path = `${prefix}${key}`;
		if (typeof value === 'string') {
			return { ...all, [path]: value };
		}
		return { ...all, ...flat(value, `${path}.`) };
	}, {});
}

function placeholdersOf(text: string): string[] {
	return (text.match(/{{ \w+ }}/g) ?? []).sort();
}

describe('the languages of the Ever Platform pages', () => {
	const { LICENCE, ...otherSections } = fileOf(LanguagesEnum.ENGLISH);
	const english = flat(LICENCE as Texts);

	it('has every language of the app', () => {
		expect(Object.keys(EVER_CONNECT_TRANSLATIONS).sort()).toEqual([...LANGUAGES].sort());
	});

	it.each(TRANSLATED)('shows the Licence section in %s, and the other sections in English', (language) => {
		const shown = shownIn(language);

		expect(shown['LICENCE']).toEqual(fileOf(language)['LICENCE']);
		expect(shown).toEqual(expect.objectContaining(otherSections));
	});

	it.each(TRANSLATED)('has every text of the Licence section in %s, with the same numbers in it', (language) => {
		const section = flat(shownIn(language)['LICENCE'] as Texts);

		expect(Object.keys(section)).toEqual(Object.keys(english));
		for (const key of Object.keys(english)) {
			expect(placeholdersOf(section[key])).toEqual(placeholdersOf(english[key]));
		}
	});

	it.each(TRANSLATED)('leaves no English in the Licence section in %s', (language) => {
		const section = flat(shownIn(language)['LICENCE'] as Texts);
		const left = Object.keys(english).filter((key) => section[key] === english[key]);

		expect(left.filter((key) => !MAY_READ_AS_ENGLISH.includes(key))).toEqual([]);
	});
});
