import { PartialType } from '@nestjs/swagger';
import { IFocusAreaCreateInput, IFocusAreaUpdateInput } from '@gauzy/contracts';
import { CreateDescribedSetupRecordDTO } from './performance-setup-record.dto';

export class CreateFocusAreaDTO extends CreateDescribedSetupRecordDTO implements IFocusAreaCreateInput {}

/** A member that is left out stays as it is; a name stated as null is refused. */
export class UpdateFocusAreaDTO
	extends PartialType(CreateFocusAreaDTO, { skipNullProperties: false })
	implements IFocusAreaUpdateInput {}
