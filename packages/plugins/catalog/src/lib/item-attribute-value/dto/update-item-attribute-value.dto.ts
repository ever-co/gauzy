import { PartialType } from '@nestjs/mapped-types';
import { ItemAttributeValueDTO } from './item-attribute-value.dto';

/** Update Item Attribute Value request DTO validation: a member that is not stated stays as it is. */
export class UpdateItemAttributeValueDTO extends PartialType(ItemAttributeValueDTO) {}
