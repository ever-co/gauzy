import { ConflictException } from '@nestjs/common';
import { DocumentFindingCode, IDocumentRef } from '@gauzy/contracts';

/** A `409`: the caller works on a version of the document that somebody else has replaced. */
export class DocumentVersionStaleException extends ConflictException {
	constructor(ref: IDocumentRef, version: number) {
		super({
			message: `Version ${version} of the document ${ref.type} ${ref.id} is out of date. Read it again and repeat the change.`,
			code: DocumentFindingCode.DOCUMENT_VERSION_STALE
		});
	}
}
