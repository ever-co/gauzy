import { PartialType } from '@nestjs/mapped-types';
import { BrandDTO } from './brand.dto';

/** Update Brand request DTO validation: a member that is not stated stays as it is. */
export class UpdateBrandDTO extends PartialType(BrandDTO) {}
