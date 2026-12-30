import { Injectable } from '@nestjs/common';
import {
	ActionTypeEnum,
	ActorTypeEnum,
	DocumentAction,
	DocumentActorKind,
	IActivityLogUpdatedValues,
	ID,
	IDocumentActor
} from '@gauzy/contracts';
import { RequestContext } from '@gauzy/core';
import { DocumentManager } from '../persistence/document-manager';
import { assertOrganizationOfTenant } from '../persistence/document-organization';
import { documentScopeOf } from '../persistence/document-scope';
import { IHistoryRowChanges, insertHistoryRow } from './document-history.store';
import { DocumentActionData, IDocumentActionRecord, IDocumentStanding } from './document-history.types';

const ACTOR_TYPES: Readonly<Record<DocumentActorKind, ActorTypeEnum>> = {
	[DocumentActorKind.USER]: ActorTypeEnum.User,
	[DocumentActorKind.AGENT]: ActorTypeEnum.Agent,
	[DocumentActorKind.SYSTEM]: ActorTypeEnum.System
};

/**
 * Records what the engine does to documents in the platform's activity log: one row per action, on the transaction of
 * the action, so an action that is rolled back leaves no trace and one that is saved is never without its record.
 */
@Injectable()
export class DocumentHistoryWriter {
	/**
	 * Appends the row of one action.
	 *
	 * @param manager The manager of the transaction the action runs in.
	 * @param record What was done, by whom and why.
	 * @throws NotFoundException when the document's organization is not one the caller reaches, or not one of the tenant.
	 */
	async record(manager: DocumentManager, record: IDocumentActionRecord): Promise<void> {
		const { ref, actor, ...action } = record;
		const scope = documentScopeOf(ref);
		await assertOrganizationOfTenant(manager, ref, scope);
		await insertHistoryRow<DocumentActionData>(manager, scope, {
			action: activityActionOf(record),
			actorType: ACTOR_TYPES[actor.kind],
			employeeId: employeeOf(actor),
			...changedColumns(record.before, record.after),
			data: { ...action, userId: actor.userId }
		});
	}
}

function activityActionOf({ action, before }: IDocumentActionRecord): ActionTypeEnum {
	if (action === DocumentAction.DELETE) {
		return ActionTypeEnum.Deleted;
	}
	return before ? ActionTypeEnum.Updated : ActionTypeEnum.Created;
}

/** The employee behind an action the signed-in person took themselves. An agent or the platform is no employee's act. */
function employeeOf(actor: IDocumentActor): ID | null {
	const user = RequestContext.currentUser();
	const isOwnAct = actor.kind === DocumentActorKind.USER && actor.userId === user?.id;
	return (isOwnAct && user?.employeeId) || null;
}

/** The state and the version, where the action changed them, in the columns the activity log lists changes from. */
function changedColumns(before: IDocumentStanding | undefined, after: IDocumentStanding): IHistoryRowChanges {
	if (!before) {
		return {};
	}
	const changed = (['state', 'version'] as const).filter((field) => before[field] !== after[field]);
	const valuesOf = (standing: IDocumentStanding) =>
		changed.map((field) => ({ [field]: standing[field] })) as unknown as IActivityLogUpdatedValues[];
	return { updatedFields: [...changed], previousValues: valuesOf(before), updatedValues: valuesOf(after) };
}
