import { MikroOrmBaseEntityRepository } from '@gauzy/core';
import { TimesheetPortion } from '../timesheet-portion.entity';

export class MikroOrmTimesheetPortionRepository extends MikroOrmBaseEntityRepository<TimesheetPortion> {}
