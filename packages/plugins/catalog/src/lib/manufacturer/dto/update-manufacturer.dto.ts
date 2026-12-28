import { PartialType } from '@nestjs/mapped-types';
import { ManufacturerDTO } from './manufacturer.dto';

/** Update Manufacturer request DTO validation: a member that is not stated stays as it is. */
export class UpdateManufacturerDTO extends PartialType(ManufacturerDTO) {}
