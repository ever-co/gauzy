import { BadRequestException, ConflictException } from '@nestjs/common';
import { DeepPartial, EntityManager, EntityTarget, FindOptionsWhere, In } from 'typeorm';
import { ID, IPagination } from '@gauzy/contracts';
import { isUniqueViolation, TranslationBase } from '@gauzy/core';
import { optionalText, requiredText } from './organization-record.rules';

/** The words of a record in one language, as a write states them. */
export interface ITranslationInput {
	languageCode: string;
}

/** The words of a record in one language, checked and as they are stored. */
export interface ITranslationWords extends ITranslationInput {
	[member: string]: unknown;
}

/** Which members of a record are translated, and where their translations are kept. */
export interface ITranslated<Translation extends TranslationBase = TranslationBase> {
	entity: EntityTarget<Translation>;
	/** The member every translation has. */
	required: string;
	/** The members a translation may leave to the default language. */
	optional?: string[];
	/** The records a read may bring along that are translated too, by the member that holds them. */
	parts?: Record<string, ITranslated>;
}

/** The record a translation belongs to. */
export interface ITranslatedRecord {
	id?: ID;
	tenantId?: ID;
	organizationId?: ID;
}

/** A read that may ask for one language. */
export interface ILanguageQuery {
	language?: string;
}

/**
 * The translations a write states, as they are stored.
 *
 * @returns Undefined when the write says nothing about translations, which leaves them as they are.
 * @throws BadRequestException When a language is listed twice, or a translation says nothing.
 */
export function statedTranslations(
	translations: ITranslationInput[] | null | undefined,
	translated: ITranslated
): ITranslationWords[] | undefined {
	if (!translations) {
		return undefined;
	}

	const languages = new Set<string>();
	return translations.map((stated) => {
		const translation = stated as ITranslationWords;
		const languageCode = requiredText(translation.languageCode, 'language of the translation');
		if (languages.has(languageCode)) {
			throw new BadRequestException(`The translation in "${languageCode}" is listed twice.`);
		}
		languages.add(languageCode);

		const words: ITranslationWords = {
			languageCode,
			[translated.required]: requiredText(
				translation[translated.required],
				`${translated.required} of the "${languageCode}" translation`
			)
		};
		for (const member of translated.optional ?? []) {
			words[member] = optionalText(translation[member] as string) ?? null;
		}
		return words;
	});
}

/**
 * Makes the stated translations the only ones of a record: a language that is listed is written, one that is not is
 * removed.
 *
 * @throws ConflictException When another request writes the same languages at the same moment.
 */
export async function replaceTranslations(
	manager: EntityManager,
	translated: ITranslated,
	record: ITranslatedRecord,
	translations: ITranslationWords[]
): Promise<void> {
	const { entity } = translated;
	const reference = { referenceId: record.id } as FindOptionsWhere<TranslationBase>;

	try {
		await manager.transaction(async (transaction) => {
			const stored = await transaction.find(entity, { where: reference });
			const byLanguage = new Map(stored.map((row) => [row.languageCode, row]));
			const kept = new Set(translations.map(({ languageCode }) => languageCode));
			const removed = stored.filter(({ languageCode }) => !kept.has(languageCode));
			const added: ITranslationWords[] = [];

			if (removed.length) {
				await transaction.delete(entity, { id: In(removed.map(({ id }) => id)) });
			}

			for (const translation of translations) {
				const row = byLanguage.get(translation.languageCode);
				if (!row) {
					added.push({
						...translation,
						referenceId: record.id,
						tenantId: record.tenantId,
						organizationId: record.organizationId
					});
				} else if (Object.entries(translation).some(([member, words]) => (row[member] ?? null) !== words)) {
					await transaction.update(entity, { id: row.id }, translation as never);
				}
			}

			if (added.length) {
				await transaction.insert(entity, added as never);
			}
		});
	} catch (error) {
		if (isUniqueViolation(error)) {
			throw new ConflictException('The translations are being changed by another request. Try again.');
		}
		throw error;
	}
}

/**
 * A record with its words in the asked language. A member the language has no words for keeps those of the default
 * language, which are the record's own.
 */
export function inLanguage<T extends object>(record: T, language: string | undefined, translated: ITranslated): T {
	if (!language) {
		return record;
	}

	const row = record as Record<string, any>;
	const words = row.translations?.find((translation: TranslationBase) => translation.languageCode === language);
	const translatedMembers = [translated.required, ...(translated.optional ?? [])]
		.filter((member) => words?.[member])
		.map((member) => [member, words[member]]);
	const translatedParts = Object.entries(translated.parts ?? {})
		.filter(([member]) => Array.isArray(row[member]))
		.map(([member, part]) => [member, row[member].map((record: object) => inLanguage(record, language, part))]);

	return { ...record, ...Object.fromEntries([...translatedMembers, ...translatedParts]) };
}

/** A page of records, each with its words in the asked language. */
export function pageInLanguage<T extends object>(
	page: IPagination<T>,
	language: string | undefined,
	translated: ITranslated
): IPagination<T> {
	return language ? { ...page, items: page.items.map((record) => inLanguage(record, language, translated)) } : page;
}

/**
 * The translations of a new record, written with it.
 *
 * They name their tenant and organization as relations too: MikroORM writes these columns from the relation, and reads
 * a bare `tenantId` only on the record itself, not on the rows below it.
 */
export function translationsOfNew<T>(translations: ITranslationWords[], record: ITranslatedRecord): DeepPartial<T>[] {
	const { tenantId, organizationId } = record;
	const scope = { tenantId, tenant: { id: tenantId }, organizationId, organization: { id: organizationId } };
	return translations.map((translation) => ({ ...translation, ...scope })) as DeepPartial<T>[];
}
