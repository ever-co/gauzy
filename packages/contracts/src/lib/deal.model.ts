import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { IPipelineStage } from './pipeline-stage.model';
import { IOrganizationContact } from './organization-contact.model';
import { IDealCrmFields } from './crm-deal.model';

// Common base interface for deal fields
interface IDealBase extends IBasePerTenantAndOrganizationEntityModel {
	title: string;
	probability: number;
	stage: IPipelineStage;
	stageId: ID;
	client?: IOrganizationContact;
	clientId?: ID;
}

// IDeal interface with the additional stage and created by user fields, and the fields the CRM adds to a deal
export interface IDeal extends IDealBase, IDealCrmFields {}

// IDealCreateInput interface, omitting user-related fields from IDeal
export interface IDealCreateInput extends IDealBase {}

// IDealFindInput type, based on IDealCreateInput
export type IDealFindInput = Partial<IDealBase>;
