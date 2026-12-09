import { IntersectionType, OmitType } from "@nestjs/swagger";
import { ISharedEntityUpdateInput } from "@gauzy/contracts";
import { TenantOrganizationBaseDTO } from "../../core/dto";
import { SharedEntity } from "../shared-entity.entity";
import { SHARED_ENTITY_LINK_COLUMNS } from "../shared-entity.links";

/**
 * Update Shared Entity DTO
 */
export class UpdateSharedEntityDTO extends IntersectionType(TenantOrganizationBaseDTO, OmitType(SharedEntity, ['token', 'entity', 'entityId', ...SHARED_ENTITY_LINK_COLUMNS])) implements ISharedEntityUpdateInput {}
