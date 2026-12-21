import { ArgumentMetadata, Injectable, Type, ValidationPipeOptions } from "@nestjs/common";
import { ReservedKeyValidationPipe } from "./reserved-key-validation.pipe";

@Injectable()
export class AbstractValidationPipe extends ReservedKeyValidationPipe {

    constructor(
        protected readonly options: ValidationPipeOptions,
        private readonly targetTypes: {
            body?: Type<any>;
            query?: Type<any>;
            param?: Type<any>;
            custom?: Type<any>;
        }
    ) {
        super(options);
    }

    async transform(value: any, metadata: ArgumentMetadata) {
        const targetType = this.targetTypes[metadata.type];
        if (!targetType) {
            return await super.transform(value, metadata);
        }
        return await super.transform(value, { ...metadata, metatype: targetType });
    }
}
