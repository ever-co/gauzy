import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { CommandBus } from '@nestjs/cqrs';
import { isNotEmpty } from '@gauzy/utils';
import { ObjectLiteral, Repository } from 'typeorm';
import { RequestContext } from './../../../../core/context';
import { ImportRecordFindOrFailCommand } from './../../../import-record';
import { ExportEntityClass, omitExportRedactionPlaceholders } from '../../../export-redact.decorator';
import { ImportEntityFieldMapOrCreateCommand } from './../import-entity-field-map-or-create.command';
import { awaitingOwnerToken, holdsProvenAddress } from '../../../../auth/proven-address';
import { isEmailAddressChange, UNCONFIRMED_EMAIL_STATE } from '../../../../user/email-change.util';

/** Table of the `User` entity (`@MultiORMEntity('user')`). */
const USER_TABLE = 'user';

/**
 * States a link that has no column of its own (`product_variant.price`) as the record it names. Under MikroORM the
 * entity ties both records together while it is created, which a bare id does not allow.
 */
const withLinkedRecords = (repository: Repository<ObjectLiteral>, row: Record<string, unknown>) => {
	const linked = { ...row };
	for (const { propertyName, relationMetadata, referencedColumn } of repository.metadata.columns ?? []) {
		const value = linked[propertyName];
		const isUnnamedLink = relationMetadata?.propertyName === propertyName && !!referencedColumn;
		if (isUnnamedLink && typeof value === 'string') {
			linked[propertyName] = { [referencedColumn.propertyName]: value };
		}
	}
	return linked;
};

@CommandHandler(ImportEntityFieldMapOrCreateCommand)
export class ImportEntityFieldMapOrCreateHandler implements ICommandHandler<ImportEntityFieldMapOrCreateCommand> {
	constructor(private readonly _commandBus: CommandBus) {}

	public async execute(event: ImportEntityFieldMapOrCreateCommand): Promise<any> {
		const { repository, where, entity, sourceId } = event;
		try {
			if (isNotEmpty(where)) {
				return await repository.findOneOrFail({
					where,
					order: {
						createdAt: 'DESC'
					}
				});
			}
			throw new NotFoundException();
		} catch (error) {
			try {
				// A row without an id in the archive was never imported. The lookup below would drop the empty
				// `sourceId` from its conditions and answer an arbitrary mapping of the table, and the row was then
				// saved over that unrelated row, keeping every column it did not state.
				if (!isNotEmpty(sourceId)) {
					throw new NotFoundException(`The import record was not found`);
				}
				const { record, success } = await this._commandBus.execute(
					new ImportRecordFindOrFailCommand({
						tenantId: RequestContext.currentTenantId(),
						sourceId,
						entityType: repository.metadata.tableName
					})
				);
				if (success && record) {
					const { destinationId } = record;
					// This row was imported before, so this is an UPDATE of a live row. An export
					// archive carries placeholders where credentials were (GHSA-j5h5-r956-rxc3); writing
					// them back would replace working tokens and password digests with masks and nulls.
					let row = omitExportRedactionPlaceholders(
						repository.metadata.target as ExportEntityClass,
						entity,
						repository.metadata.columns
					);
					if (repository.metadata.tableName === USER_TABLE) {
						row = await this._withServerOwnedEmailConfirmation(repository, destinationId, row);
					}
					return await repository.save({
						id: destinationId,
						...withLinkedRecords(repository, row)
					});
				}
				throw new NotFoundException(`The import record was not found`);
			} catch (error) {
				return await this._create(repository, entity);
			}
		}
	}

	/**
	 * A user's e-mail confirmation (and its pending link/code) is only ever set by the server: by
	 * the confirmation flow, for the address it was sent to. An archive row must not set it — that
	 * would mark any address as confirmed, or plant a code the confirm endpoint accepts — and an
	 * archive row that moves the user to a different address resets it, as every other address
	 * change does. A row that brings another password asks the owner to confirm the address again, as
	 * a password set by an administrator does (`UserService.updateProfile`): whoever made the archive
	 * knows it. New rows are unaffected: those columns are not inserted.
	 */
	private async _withServerOwnedEmailConfirmation(repository, id: string, row: Record<string, any>) {
		const {
			emailVerifiedAt: _emailVerifiedAt,
			emailToken: _emailToken,
			code: _code,
			codeExpireAt: _codeExpireAt,
			...rest
		} = row;
		const statesEmail = 'email' in rest;
		const statesPassword = !!rest.hash;
		if (!statesEmail && !statesPassword) {
			return rest;
		}
		const current = await repository.findOne({
			where: { id },
			select: { id: true, email: true, hash: true, emailVerifiedAt: true, emailToken: true }
		});
		if (statesEmail && isEmailAddressChange(current?.email, rest.email)) {
			return { ...rest, ...UNCONFIRMED_EMAIL_STATE };
		}

		const isPasswordChanged = statesPassword && rest.hash !== current?.hash;
		const isOwnAccount = RequestContext.currentUserId() === id;
		if (isPasswordChanged && !isOwnAccount && holdsProvenAddress(current)) {
			return { ...rest, emailToken: awaitingOwnerToken() };
		}
		return rest;
	}

	private async _create(repository, entity) {
		try {
			// A blank id cell is mapped to `null`, which would be inserted as the primary key instead of a new one.
			const { id, ...rest } = (entity ?? {}) as Record<string, unknown>;
			const row = isNotEmpty(id) ? entity : rest;
			const obj = repository.create(withLinkedRecords(repository, row));
			// https://github.com/Microsoft/TypeScript/issues/21592
			return await repository.save(obj as any);
		} catch (err) {
			throw new BadRequestException(err);
		}
	}
}
