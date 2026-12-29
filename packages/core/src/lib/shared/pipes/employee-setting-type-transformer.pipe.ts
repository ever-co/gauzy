import { ValueTransformer } from 'typeorm';
import { EmployeeSettingTypeEnum } from '@gauzy/contracts';

/**
 * EmployeeSettingTypeTransformerPipe handles the conversion between the enum string values
 * (used in the application) and the integer values (stored in the database).
 */
export class EmployeeSettingTypeTransformerPipe implements ValueTransformer {
	/**
	 * Converts the enum string value to its integer representation when writing to the database.
	 *
	 * @param value - The `EmployeeSettingTypeEnum` value ('Normal', 'Task-View', 'Custom', 'Docs-View').
	 * @returns The corresponding integer value to be stored in the database.
	 */
	to(value: EmployeeSettingTypeEnum): number {
		switch (value) {
			case EmployeeSettingTypeEnum.TASK_VIEWS:
				return 1;
			case EmployeeSettingTypeEnum.CUSTOM:
				return 2;
			case EmployeeSettingTypeEnum.DOCS_VIEWS:
				return 3;
			default:
				return 0; // Default is NORMAL
		}
	}

	/**
	 * Converts the integer value to its corresponding `EmployeeSettingTypeEnum` string when reading from the database.
	 *
	 * @param value - The integer value (0, 1, 2 or 3) from the database.
	 * @returns The corresponding `EmployeeSettingTypeEnum` ('Normal', 'Task-View', 'Custom', 'Docs-View').
	 */
	from(value: number): EmployeeSettingTypeEnum {
		switch (value) {
			case 1:
				return EmployeeSettingTypeEnum.TASK_VIEWS;
			case 2:
				return EmployeeSettingTypeEnum.CUSTOM;
			case 3:
				return EmployeeSettingTypeEnum.DOCS_VIEWS;
			default:
				return EmployeeSettingTypeEnum.NORMAL;
		}
	}
}
