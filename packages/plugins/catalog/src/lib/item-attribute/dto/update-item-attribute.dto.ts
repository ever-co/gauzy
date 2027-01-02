import { PartialType } from '@nestjs/mapped-types';
import { ItemAttributeDTO } from './item-attribute.dto';

/** Update Item Attribute request DTO validation: a member that is not stated stays as it is. */
export class UpdateItemAttributeDTO extends PartialType(ItemAttributeDTO) {}
