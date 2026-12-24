import { PickType } from '@nestjs/swagger';
import { ITermsNoticeSeenInput } from '@gauzy/contracts';
import { TermsAcceptanceClaimDTO } from './terms-acceptance-claim.dto';

/** The document and version whose notice was shown. The person and the moment are the server's to know. */
export class TermsNoticeSeenDTO
	extends PickType(TermsAcceptanceClaimDTO, ['documentId', 'version'] as const)
	implements ITermsNoticeSeenInput {}
