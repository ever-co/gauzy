import { ApiPropertyOptional, IntersectionType, OmitType } from "@nestjs/swagger";
import { IsDateString, IsOptional } from "class-validator";
import { ISharedEntityCreateInput } from "@gauzy/contracts";
import { TenantOrganizationBaseDTO } from "../../core/dto";
import { SharedEntity } from "../shared-entity.entity";
import { SHARED_ENTITY_LINK_COLUMNS } from "../shared-entity.links";

/**
 * Create Shared Entity DTO
 */
export class CreateSharedEntityDTO extends IntersectionType(TenantOrganizationBaseDTO, OmitType(SharedEntity, ['token', ...SHARED_ENTITY_LINK_COLUMNS])) implements ISharedEntityCreateInput {
    /** When the link stops opening. Without it, the link never expires, as every link did before. */
    @ApiPropertyOptional({ type: () => String, description: 'When the link stops opening; none for no end.' })
    @IsOptional()
    @IsDateString()
    readonly expiresAt?: string | null;
}
