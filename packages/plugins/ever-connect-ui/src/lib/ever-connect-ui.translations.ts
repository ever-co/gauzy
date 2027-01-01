import ar from '../i18n/ar.json';
import bg from '../i18n/bg.json';
import de from '../i18n/de.json';
import en from '../i18n/en.json';
import es from '../i18n/es.json';
import fr from '../i18n/fr.json';
import he from '../i18n/he.json';
import it from '../i18n/it.json';
import nl from '../i18n/nl.json';
import pl from '../i18n/pl.json';
import pt from '../i18n/pt.json';
import ru from '../i18n/ru.json';
import zh from '../i18n/zh.json';

/** The texts of this plugin in one language, by section. */
type PluginTexts = Record<string, unknown>;

/**
 * A language with the English sections in place of those it does not have.
 *
 * The app merges the bundle of the current language only (`applyPluginTranslations`): a text missing from that
 * bundle would show as its key, not in English.
 */
export function withEnglishSections(english: PluginTexts, language: PluginTexts): PluginTexts {
	return { ...english, ...language };
}

/** The texts of this plugin in every language of the app. */
export const EVER_CONNECT_TRANSLATIONS = {
	en,
	ar: withEnglishSections(en, ar),
	bg: withEnglishSections(en, bg),
	de: withEnglishSections(en, de),
	es: withEnglishSections(en, es),
	fr: withEnglishSections(en, fr),
	he: withEnglishSections(en, he),
	it: withEnglishSections(en, it),
	nl: withEnglishSections(en, nl),
	pl: withEnglishSections(en, pl),
	pt: withEnglishSections(en, pt),
	ru: withEnglishSections(en, ru),
	zh: withEnglishSections(en, zh)
};
