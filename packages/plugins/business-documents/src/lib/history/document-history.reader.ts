import { Injectable } from '@nestjs/common';
import {
	ActorTypeEnum,
	DocumentActorKind,
	IDocumentActor,
	IDocumentHistoryEntry,
	IDocumentRef
} from '@gauzy/contracts';
import { BusinessDocumentIndexService } from '../index/business-document-index.service';
import { DocumentManager } from '../persistence/document-manager';
import { documentScopeOf } from '../persistence/document-scope';
import { BusinessDocumentTypeRegistry } from '../registry/business-document-type.registry';
import { IStoredHistoryRow, findHistoryRows } from './document-history.store';
import { DocumentActionData } from './document-history.types';

const ACTOR_KINDS: Readonly<Record<ActorTypeEnum, DocumentActorKind>> = {
	[ActorTypeEnum.User]: DocumentActorKind.USER,
	[ActorTypeEnum.Agent]: DocumentActorKind.AGENT,
	[ActorTypeEnum.System]: DocumentActorKind.SYSTEM
};

/** Reads the history of a document: what the engine recorded, together with what its owner did on its own. */
@Injectable()
export class DocumentHistoryReader {
	constructor(
		private readonly registry: BusinessDocumentTypeRegistry,
		private readonly index: BusinessDocumentIndexService
	) {}

	/**
	 * Every entry of a document's history, the oldest first.
	 *
	 * @param manager A manager of the ORM the installation runs; the read needs no transaction.
	 * @param ref The document.
	 * @throws NotFoundException when the caller's organization has no such document, before its owner is asked.
	 */
	async read(manager: DocumentManager, ref: IDocumentRef): Promise<IDocumentHistoryEntry[]> {
		await this.index.get(manager, ref);

		const scope = documentScopeOf(ref);
		const recorded = await findHistoryRows<DocumentActionData>(manager, scope);
		const adapter = this.registry.get(ref.type)?.adapter;
		const ofOwner = (await adapter?.history?.({ ...ref, tenantId: scope.tenantId })) ?? [];

		const entries = [...recorded.map(historyEntryOf), ...ofOwner];
		return entries.sort((first, second) => Date.parse(first.at) - Date.parse(second.at));
	}
}

function historyEntryOf({ createdAt, actorType, data }: IStoredHistoryRow<DocumentActionData>): IDocumentHistoryEntry {
	const { action, reason, changeSetId, userId, before, after, details } = data;
	return {
		at: createdAt.toISOString(),
		actor: { kind: ACTOR_KINDS[actorType], userId } as IDocumentActor,
		action,
		version: after.version,
		reason,
		changeSetId,
		data: { before, after, details }
	};
}
