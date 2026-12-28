import { BadRequestException, Injectable } from '@nestjs/common';
import { ID } from '@gauzy/contracts';
import { ProductOptionGroup, RequestContext } from '@gauzy/core';
import { ItemAttributeValueTranslation } from '../item-attribute-value/item-attribute-value-translation.entity';
import { ItemAttributeValue } from '../item-attribute-value/item-attribute-value.entity';
import { ItemAttributeKind } from '../item-master.types';
import { ItemVariantAttribute } from '../item-variant-attribute/item-variant-attribute.entity';
import { requiredText } from '../shared/organization-record.rules';
import { OrganizationRecordService } from '../shared/organization-record.service';
import { ITranslated } from '../shared/translations';
import { UpdateItemAttributeDTO } from './dto';
import { ItemAttributeTranslation } from './item-attribute-translation.entity';
import { ItemAttribute } from './item-attribute.entity';
import { IAttributeRange, assertRange, refusedByRange } from './item-attribute.rules';
import { OptionGroupLinkService } from './option-group-link.service';
import { MikroOrmItemAttributeRepository } from './repository/mikro-orm-item-attribute.repository';
import { TypeOrmItemAttributeRepository } from './repository/type-orm-item-attribute.repository';

/**
 * The properties the variants of an organization differ by: a list of values, a numeric range or a free text.
 *
 * What variants already hold stays valid: the kind of an attribute in use cannot change, and its range cannot be
 * narrowed past a number a variant has.
 */
@Injectable()
export class ItemAttributeService extends OrganizationRecordService<ItemAttribute, UpdateItemAttributeDTO> {
	protected readonly noun = 'attribute';
	protected readonly codeMember = 'code' as const;
	protected override readonly translated: ITranslated = {
		entity: ItemAttributeTranslation,
		required: 'name',
		parts: { values: { entity: ItemAttributeValueTranslation, required: 'value' } }
	};

	constructor(
		readonly typeOrmItemAttributeRepository: TypeOrmItemAttributeRepository,
		readonly mikroOrmItemAttributeRepository: MikroOrmItemAttributeRepository,
		private readonly optionGroupLinkService: OptionGroupLinkService
	) {
		super(typeOrmItemAttributeRepository, mikroOrmItemAttributeRepository);
	}

	protected async checkedMembers(
		input: UpdateItemAttributeDTO,
		_organizationId: ID,
		stored?: ItemAttribute
	): Promise<Partial<ItemAttribute>> {
		const kind = input.kind ?? stored?.kind;
		if (!kind) {
			throw new BadRequestException('State the kind of the attribute.');
		}
		if (stored && kind !== stored.kind) {
			await this.assertKindMayChange(stored);
		}

		return {
			kind,
			name: stored && input.name === undefined ? undefined : requiredText(input.name, 'name of the attribute'),
			position: input.position ?? (stored ? undefined : 0),
			...(await this.checkedRange(input, kind, stored))
		} as Partial<ItemAttribute>;
	}

	/** An attribute a variant holds a value of cannot be deleted or retired. */
	protected async assertUnused(attribute: ItemAttribute, { retired }: { retired: boolean }): Promise<void> {
		const rows = await this.variantValuesOf(attribute, retired);
		const variants = rows || (await this.optionGroupLinkService.countVariantsWith({ attributeId: attribute.id }));

		if (variants) {
			throw new BadRequestException(`${variants} variant(s) have a value of "${attribute.name}".`);
		}
	}

	protected override async releaseReferences(attribute: ItemAttribute): Promise<void> {
		await this.optionGroupLinkService.releaseAttribute(attribute.id);
	}

	/** The bounds and the step as they are stored: whole for a range attribute, none for the other kinds. */
	private async checkedRange(
		input: UpdateItemAttributeDTO,
		kind: ItemAttributeKind,
		stored?: ItemAttribute
	): Promise<IAttributeRange> {
		if (kind !== ItemAttributeKind.RANGE) {
			if ([input.rangeMin, input.rangeMax, input.rangeStep].some((bound) => typeof bound === 'number')) {
				throw new BadRequestException('Only a range attribute has a minimum, a maximum and a step.');
			}
			return { rangeMin: null, rangeMax: null, rangeStep: null };
		}

		const range: IAttributeRange = {
			rangeMin: input.rangeMin === undefined ? stored?.rangeMin : input.rangeMin,
			rangeMax: input.rangeMax === undefined ? stored?.rangeMax : input.rangeMax,
			rangeStep: input.rangeStep === undefined ? stored?.rangeStep : input.rangeStep
		};
		assertRange(range);
		if (stored) {
			await this.assertNumbersStayAllowed(stored, range);
		}
		return range;
	}

	private async assertNumbersStayAllowed(attribute: ItemAttribute, range: IAttributeRange): Promise<void> {
		const rows: Array<{ held: string | number }> = await this.typeOrmItemAttributeRepository.manager
			.createQueryBuilder(ItemVariantAttribute, 'row')
			.select('row.numericValue', 'held')
			.distinct(true)
			.where('row.attributeId = :attributeId AND row.tenantId = :tenantId AND row.numericValue IS NOT NULL', {
				attributeId: attribute.id,
				tenantId: RequestContext.currentTenantId()
			})
			.getRawMany();
		const refused = rows.map(({ held }) => Number(held)).filter((held) => refusedByRange(held, range));

		if (refused.length) {
			throw new BadRequestException(
				`Variants have numbers the new range of "${attribute.name}" does not allow: ` +
					`${refused.slice(0, 5).join(', ')}${refused.length > 5 ? ', …' : ''}.`
			);
		}
	}

	private async assertKindMayChange(attribute: ItemAttribute): Promise<void> {
		const { manager } = this.typeOrmItemAttributeRepository;
		const ofAttribute = { attributeId: attribute.id, tenantId: RequestContext.currentTenantId() };
		const uses = [
			await this.variantValuesOf(attribute, false),
			await manager.count(ItemAttributeValue, { where: ofAttribute }),
			await manager.count(ProductOptionGroup, { where: ofAttribute })
		];

		if (uses.some((count) => count > 0)) {
			throw new BadRequestException(
				`The kind of "${attribute.name}" cannot change while it has values, variants or linked option groups.`
			);
		}
	}

	private variantValuesOf(attribute: ItemAttribute, retired: boolean): Promise<number> {
		return this.typeOrmItemAttributeRepository.manager.count(ItemVariantAttribute, {
			where: { attributeId: attribute.id, tenantId: RequestContext.currentTenantId() },
			withDeleted: retired
		});
	}
}
