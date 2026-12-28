import { BadRequestException } from '@nestjs/common';
import { DeepPartial, DeleteResult, FindOptionsWhere } from 'typeorm';
import { ID, IPagination } from '@gauzy/contracts';
import { ImageAsset, LegacyFindOneOptions, RequestContext, TenantOrganizationBaseEntity } from '@gauzy/core';
import { CatalogCrudService } from '../catalog-crud.service';
import {
	IOrganizationInput,
	assertOfOrganization,
	assertOrganizationKept,
	organizationOfNew,
	requiredText,
	statedMembers
} from './organization-record.rules';
import {
	ILanguageQuery,
	ITranslated,
	ITranslationInput,
	ITranslationWords,
	inLanguage,
	pageInLanguage,
	replaceTranslations,
	statedTranslations,
	translationsOfNew
} from './translations';

/** The words of a record in other languages, as a write states them. */
export interface ITranslationsInput {
	translations?: ITranslationInput[] | null;
}

/**
 * The records an organization keeps once and names by a code: brands, manufacturers and item attributes.
 *
 * A code is held by one live record of the organization. A retired record keeps its code, so it can be restored only
 * while nobody took the code meanwhile. The unique index behind the rule covers two writes at the same moment, and
 * this service gives the answer a person can act on.
 */
export abstract class OrganizationRecordService<
	T extends TenantOrganizationBaseEntity,
	Input extends IOrganizationInput & ITranslationsInput
> extends CatalogCrudService<T> {
	/** What a refusal calls the record. */
	protected abstract readonly noun: string;

	/** The member that holds the code. */
	protected abstract readonly codeMember: keyof T & keyof Input & string;

	/** What a refusal calls the code. */
	protected readonly codeName: string = 'code';

	/** The translated members, for a record that has translations. */
	protected readonly translated?: ITranslated;

	/**
	 * The members of a write besides the code and the translations, checked and as they are stored. A member the write
	 * does not state is left out or undefined.
	 *
	 * @param input What the write states.
	 * @param organizationId The organization of the record.
	 * @param stored The record an update changes; none for a new record.
	 */
	protected abstract checkedMembers(input: Input, organizationId: ID, stored?: T): Promise<Partial<T>>;

	/** Refuses, with the reason, to delete or retire a record that is in use. */
	protected abstract assertUnused(record: T, options: { retired: boolean }): Promise<void>;

	/** A page of records, in the default language or in the asked one. */
	public override async findAll(filter?: any): Promise<IPagination<T>> {
		const { language, ...options } = (filter ?? {}) as ILanguageQuery;
		return this.pageIn(await super.findAll(options), language);
	}

	/** A page of records, in the default language or in the asked one. */
	public override async paginate(filter?: any): Promise<IPagination<T>> {
		const { language, ...options } = (filter ?? {}) as ILanguageQuery;
		return this.pageIn(await super.paginate(options), language);
	}

	/** One record, in the default language or in the asked one. */
	public async findOneInLanguage(id: ID, language?: string, options?: LegacyFindOneOptions<T>): Promise<T> {
		const record = await this.findOneByIdString(id, options);
		return this.translated ? inLanguage(record, language, this.translated) : record;
	}

	/**
	 * Creates a record in the organization the write names, or in the caller's.
	 *
	 * @throws BadRequestException When the code is missing or taken, or a member is refused.
	 */
	public override async create(input: any): Promise<T> {
		const stated = input as Input;
		const organizationId = organizationOfNew(stated, this.noun);
		const code = this.codeOf(stated);
		const translations = this.translationsOf(stated);
		const members = await this.checkedMembers(stated, organizationId);
		await this.assertCodeFree(code, organizationId);

		const { id } = await super.create({
			...statedMembers(members),
			[this.codeMember]: code,
			organizationId,
			...(translations
				? {
						translations: translationsOfNew(translations, {
							tenantId: RequestContext.currentTenantId(),
							organizationId
						})
					}
				: {})
		} as unknown as DeepPartial<T>);

		return this.findOneByIdString(id);
	}

	/**
	 * Changes the members a write states. Stated translations replace the record's; without them they stay as they are.
	 *
	 * @throws BadRequestException When the code is taken, a member is refused, or the write names another organization.
	 */
	public override async update(id: any, input: any): Promise<T> {
		const stated = input as Input;
		const stored = await this.findOneByIdString(id as ID);
		assertOrganizationKept(stated, stored.organizationId, this.noun);

		const code = stated[this.codeMember] === undefined ? undefined : this.codeOf(stated);
		const translations = this.translationsOf(stated);
		const members = await this.checkedMembers(stated, stored.organizationId, stored);
		if (code !== undefined && code !== (stored[this.codeMember] as unknown)) {
			await this.assertCodeFree(code, stored.organizationId, stored.id);
		}

		await super.update(stored.id, statedMembers({ ...members, [this.codeMember]: code }) as any);
		if (translations) {
			await replaceTranslations(this.typeOrmRepository.manager, this.translated, stored, translations);
		}

		return this.findOneByIdString(stored.id);
	}

	/**
	 * Deletes a record nothing uses, whether it is live or retired.
	 *
	 * @throws BadRequestException When the record is in use.
	 */
	public override async delete(criteria: string | FindOptionsWhere<T>): Promise<DeleteResult> {
		const conditions = typeof criteria === 'string' ? { id: criteria } : criteria;
		const { success, record } = await this.findOneOrFailByOptions({
			where: conditions as FindOptionsWhere<T>,
			withDeleted: true
		});
		if (!success) {
			return { raw: [], affected: 0 };
		}

		await this.assertUnused(record, { retired: true });
		await this.releaseReferences(record);
		return super.delete(record.id, { withDeleted: true });
	}

	/**
	 * Retires a record nothing uses. It keeps its members and translations for {@link softRecover}.
	 *
	 * @throws BadRequestException When the record is in use.
	 */
	public override async softRemove(id: ID): Promise<T> {
		await this.assertUnused(await this.findOneByIdString(id), { retired: false });
		return super.softRemove(id, this.withTranslations());
	}

	/**
	 * Restores a retired record.
	 *
	 * @throws BadRequestException When a live record took its code meanwhile.
	 */
	public override async softRecover(id: ID): Promise<T> {
		const retired = await this.findOneByIdString(id, { withDeleted: true });
		await this.assertCodeFree(retired[this.codeMember] as unknown as string, retired.organizationId, retired.id);
		await super.softRecover(id, this.withTranslations());
		return this.findOneByIdString(id);
	}

	/**
	 * Lets go of the columns that name a record about to be deleted. SQLite has no foreign key on the columns the
	 * plugin added to the product tables, so the rule of those keys is kept here on every database.
	 */
	protected async releaseReferences(_record: T): Promise<void> {
		return undefined;
	}

	/**
	 * The logo a write states: an image of the record's organization, or one the whole tenant shares.
	 *
	 * @returns Undefined when the write says nothing about the logo, which keeps it; null when it removes the logo.
	 */
	protected async checkedLogo(logoId: ID | null | undefined, organizationId: ID): Promise<ID | null | undefined> {
		if (logoId) {
			await assertOfOrganization(this.typeOrmRepository.manager, ImageAsset, [logoId], organizationId, 'logo', {
				tenantWide: true
			});
		}
		return logoId;
	}

	private codeOf(input: Input): string {
		return requiredText(input[this.codeMember], `${this.codeName} of the ${this.noun}`);
	}

	private translationsOf(input: Input): ITranslationWords[] | undefined {
		return this.translated ? statedTranslations(input.translations, this.translated) : undefined;
	}

	private async assertCodeFree(code: string, organizationId: ID, exceptId?: ID): Promise<void> {
		const { success, record } = await this.findOneOrFailByWhereOptions({
			[this.codeMember]: code,
			organizationId
		} as FindOptionsWhere<T>);

		if (success && record.id !== exceptId) {
			throw new BadRequestException(
				`"${code}" is already the ${this.codeName} of another ${this.noun} of this organization.`
			);
		}
	}

	private pageIn(page: IPagination<T>, language?: string): IPagination<T> {
		return this.translated ? pageInLanguage(page, language, this.translated) : page;
	}

	private withTranslations(): any {
		return this.translated ? { relations: { translations: true } } : undefined;
	}
}
