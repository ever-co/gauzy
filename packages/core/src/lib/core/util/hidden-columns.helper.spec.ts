// Must stay first: loads the entity graph before an entity is read (see user.create.handler.spec.ts).
import '../entities/internal';

import { Exclude, Transform } from 'class-transformer';
import { EntityMetadata, getMetadataArgsStorage } from 'typeorm';
import { ExportRedacted } from '../../export-import/export-redact.decorator';
import { IsSecret } from '../decorators/is-secret';
import { MultiORMColumn } from '../decorators/entity/column.decorator';
import { coreEntities } from '../entities';
import { isHiddenColumn } from './hidden-columns.helper';

class Sample {
	@MultiORMColumn({ type: String })
	name: string;

	@MultiORMColumn({ type: String, select: false })
	unselected: string;

	@MultiORMColumn({ type: String, hidden: true })
	hidden: string;

	@Exclude()
	@MultiORMColumn({ type: String })
	excluded: string;

	@Exclude({ toPlainOnly: true })
	@MultiORMColumn({ type: String })
	excludedFromAnswers: string;

	@Exclude({ toClassOnly: true })
	@MultiORMColumn({ type: String })
	readOnly: string;

	@ExportRedacted()
	@MultiORMColumn({ type: String })
	redacted: string;

	@IsSecret()
	@MultiORMColumn({ type: String })
	secret: string;

	@Transform(({ value }) => value.trim())
	@MultiORMColumn({ type: String })
	trimmed: string;
}

/** The metadata TypeORM builds of a class, as far as the helper reads it. */
function metadataOf(entity: any): EntityMetadata {
	const columns = getMetadataArgsStorage().filterColumns([entity]);
	return {
		name: entity.name,
		target: entity,
		findColumnWithPropertyPath: (path: string) => {
			const column = columns.find((it) => it.propertyName === path);
			return column && { propertyName: path, isSelect: column.options.select !== false };
		}
	} as unknown as EntityMetadata;
}

describe('isHiddenColumn', () => {
	it.each(['unselected', 'hidden', 'excluded', 'excludedFromAnswers', 'redacted', 'secret'])(
		'says so of a column declared %s',
		(property) => {
			expect(isHiddenColumn(metadataOf(Sample), property)).toBe(true);
		}
	);

	it.each(['name', 'readOnly', 'trimmed'])('leaves an ordinary column alone: %s', (property) => {
		expect(isHiddenColumn(metadataOf(Sample), property)).toBe(false);
	});

	it.each([
		['User', 'hash'],
		['User', 'refreshToken'],
		['OrganizationProject', 'billRateValue'],
		['OrganizationProjectEmployee', 'billRateValue'],
		['TimeLog', 'payRateValue'],
		['TimeLog', 'projectBillRateValue'],
		['TimeLog', 'projectMemberBillRateValue'],
		['Employee', 'payRateValue'],
		['TenantSetting', 'value'],
		['Invoice', 'token'],
		['CustomSmtp', 'password'],
		['EmbedSiteGrant', 'keyHash'],
		['SavedReport', 'shareTokenHash']
	])('covers %s.%s', (name, property) => {
		const entity = coreEntities.find((it: any) => it.name === name);

		expect(entity).toBeDefined();
		expect(isHiddenColumn(metadataOf(entity), property)).toBe(true);
	});

	it.each([
		['User', 'firstName'],
		['OrganizationProject', 'name'],
		['Invoice', 'invoiceNumber'],
		['Employee', 'billRateValue'],
		['TimeLog', 'billRateValue'],
		['ImageAsset', 'url']
	])('keeps %s.%s', (name, property) => {
		const entity = coreEntities.find((it: any) => it.name === name);

		expect(entity).toBeDefined();
		expect(isHiddenColumn(metadataOf(entity), property)).toBe(false);
	});
});
