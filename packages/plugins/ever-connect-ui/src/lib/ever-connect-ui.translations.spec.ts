import { LanguagesEnum } from '@gauzy/contracts';
import { applyPluginTranslations } from '@gauzy/plugin-ui';
// Namespace imports: this project's spec build has no `esModuleInterop` (the plugin's own default imports are the bundler's).
import * as ar from '../i18n/ar.json';
import * as bg from '../i18n/bg.json';
import * as de from '../i18n/de.json';
import * as en from '../i18n/en.json';
import * as es from '../i18n/es.json';
import * as fr from '../i18n/fr.json';
import * as he from '../i18n/he.json';
import * as italian from '../i18n/it.json';
import * as nl from '../i18n/nl.json';
import * as pl from '../i18n/pl.json';
import * as pt from '../i18n/pt.json';
import * as ru from '../i18n/ru.json';
import * as zh from '../i18n/zh.json';
import { EVER_CONNECT_TRANSLATIONS, withEnglishSections } from './ever-connect-ui.translations';

type Texts = { [key: string]: string | Texts };

const TRANSLATED = Object.entries({ ar, bg, de, es, fr, he, it: italian, nl, pl, pt, ru, zh });

/** The same word in some languages, or a name. */
const MAY_READ_AS_ENGLISH = ['TITLE', 'CONNECTION', 'LICENCE', 'PLAN'];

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
	const english = flat(en.LICENCE);

	it('has every language of the app', () => {
		expect(Object.keys(EVER_CONNECT_TRANSLATIONS).sort()).toEqual(Object.values(LanguagesEnum).sort());
	});

	it.each(TRANSLATED)('has the whole Licence section in %s, with the same numbers in it', (_language, texts) => {
		const section = flat(texts.LICENCE);

		expect(Object.keys(section)).toEqual(Object.keys(english));
		for (const key of Object.keys(english)) {
			expect(placeholdersOf(section[key])).toEqual(placeholdersOf(english[key]));
		}
	});

	it.each(TRANSLATED)('leaves no English in the Licence section in %s', (_language, texts) => {
		const section = flat(texts.LICENCE);
		const left = Object.keys(english).filter((key) => section[key] === english[key]);

		expect(left.filter((key) => !MAY_READ_AS_ENGLISH.includes(key))).toEqual([]);
	});

	it('shows a section that a language does not have in English, never as its key', () => {
		const shown: Record<string, Texts> = { de: { MENU: 'x' } };
		applyPluginTranslations(
			{ translationNamespace: 'EVER_CONNECT', translations: { en, de: withEnglishSections(en, de) } },
			{
				getCurrentLang: () => 'de',
				getFallbackLang: () => 'en',
				getTranslations: (language: string) => shown[language],
				setTranslation: (language: string, texts: Texts) => {
					shown[language] = { ...shown[language], ...texts };
				},
				onLangChange: { subscribe: () => undefined }
			} as unknown as Parameters<typeof applyPluginTranslations>[1]
		);

		const page = shown['de']['EVER_CONNECT'] as Texts;
		expect((page['LICENCE'] as Texts)['MANAGE']).toBe('Auf Ever Platform verwalten');
		expect(page['TABS']).toEqual(en.TABS);
	});
});
