import { ArgumentMetadata, Injectable, PipeTransform } from "@nestjs/common";
import { recordSentValueWrapper } from "./reserved-key-validation.pipe";

const LIST_KEY = "list";

@Injectable()
export class BulkBodyLoadTransformPipe implements PipeTransform<string>  {

    transform(value: string, metadata: ArgumentMetadata) {
        const wrapper = { [LIST_KEY]: value };
        recordSentValueWrapper(wrapper, LIST_KEY);
        return wrapper;
    }
    
}