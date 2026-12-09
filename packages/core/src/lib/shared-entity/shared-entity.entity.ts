import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
// eslint-disable-next-line @typescript-eslint/no-unused-vars
import { EntityRepositoryType } from "@mikro-orm/core";
import { Exclude } from "class-transformer";
import { IsNotEmpty, IsObject, IsOptional, IsString } from "class-validator";
import { isMySQL, isPostgres } from "@gauzy/config";
import { ISharedEntity, IShareRule, JsonData } from "@gauzy/contracts";
import { BasePerEntityType } from "../core/entities/internal";
import { ColumnIndex, MultiORMColumn, MultiORMEntity } from "../core/decorators/entity";
import { MikroOrmSharedEntityRepository } from "./repository/mikro-orm-shared-entity.repository";
import { ExportRedacted } from "../export-import/export-redact.decorator";

@MultiORMEntity('shared_entity', { mikroOrmRepository: () => MikroOrmSharedEntityRepository })
export class SharedEntity extends BasePerEntityType implements ISharedEntity {
    [EntityRepositoryType]?: MikroOrmSharedEntityRepository;

    /**
     * The token that is used to identify and access the shared entity.
     */
    @ExportRedacted()
    @ApiProperty({ type: () => String })
    @IsString()
    @IsNotEmpty()
    @ColumnIndex({ unique: true })
    @MultiORMColumn()
    token: string;

    /**
     * The rules that define how the shared entity is shared — Essentially stores entity fields and relations that are shared.
     */
    @ApiProperty({ type: () => Object })
    @IsNotEmpty()
    @IsObject()
    @MultiORMColumn({
        type: isPostgres() ? 'jsonb' : isMySQL() ? 'json' : 'text'
     })
    shareRules: IShareRule | string;

    /**
     * The additional options for the shared entity.
     */
    @ApiPropertyOptional({ type: () => Object })
    @IsOptional()
    @IsObject()
    @MultiORMColumn({
        type: isPostgres() ? 'jsonb' : isMySQL() ? 'json' : 'text',
        nullable: true
    })
    sharedOptions?: JsonData;

    /**
     * The SHA-256 of the token, the lookup key of a link created while the access feature is on. A link created
     * before has none and opens by its token.
     */
    @ExportRedacted({ blank: true })
    @Exclude({ toPlainOnly: true })
    @ColumnIndex('IDX_shared_entity_token_hash', { unique: true })
    @MultiORMColumn({ nullable: true, length: 64, hidden: true })
    tokenHash?: string | null;

    /** The first characters of a hashed link's token, not secret, so a list can tell links apart. */
    @ApiPropertyOptional({ type: () => String, maxLength: 12 })
    @MultiORMColumn({ nullable: true, length: 12 })
    tokenPrefix?: string | null;

    /** A sealed copy of the token, for the link types that store only its hash. */
    @ExportRedacted({ blank: true })
    @Exclude({ toPlainOnly: true })
    @MultiORMColumn({ type: 'text', nullable: true, hidden: true })
    tokenEncrypted?: string | null;

    /** When the link stops opening. Null: never. */
    @ApiPropertyOptional({ type: () => Date })
    @MultiORMColumn({ nullable: true })
    expiresAt?: Date | null;

    /** When the link was revoked. A revoked link never opens again. */
    @ApiPropertyOptional({ type: () => Date })
    @MultiORMColumn({ nullable: true })
    revokedAt?: Date | null;

    /** How many times the link was opened. Links created before the count existed start at zero. */
    @ApiPropertyOptional({ type: () => Number, default: 0 })
    @MultiORMColumn({ type: 'int', nullable: true, default: 0 })
    viewCount?: number | null;

    /** When the link was last opened. */
    @ApiPropertyOptional({ type: () => Date })
    @MultiORMColumn({ nullable: true })
    lastViewedAt?: Date | null;

    /** Whether the link opens only once its named recipient gives the code emailed to them. */
    @ApiPropertyOptional({ type: () => Boolean, default: false })
    @MultiORMColumn({ type: Boolean, nullable: true, default: false })
    requireCode?: boolean | null;

    /** The hash of the email address of the link's named recipient. */
    @ExportRedacted({ blank: true })
    @Exclude({ toPlainOnly: true })
    @MultiORMColumn({ nullable: true, length: 64, hidden: true })
    recipientEmailHash?: string | null;
}
