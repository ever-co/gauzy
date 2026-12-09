import { IOrganizationContactEntityMutationInput, IRelationalOrganizationContact } from './organization-contact.model';
import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { IEmployee, IEmployeeEntityMutationInput, IEmployeeEntityInput } from './employee.model';
import { ITaggable } from './tag.model';

/**
 * Proposal Status Enum
 */
export enum ProposalStatusEnum {
	SENT = 'SENT',
	ACCEPTED = 'ACCEPTED'
}

// Base interface for common proposal fields
export interface IProposalBase extends IBasePerTenantAndOrganizationEntityModel, ITaggable {
	jobPostUrl?: string;
	valueDate?: Date;
	jobPostContent: string;
	proposalContent: string;
	status?: ProposalStatusEnum;
}

export interface IProposal extends IProposalBase, IEmployeeEntityInput, IRelationalOrganizationContact {
	author?: IEmployee;
}

/**
 * Proposal Base Create Input
 */
export interface IProposalBaseCreateInput extends IEmployeeEntityMutationInput, Partial<IProposalBase> {}

/**
 * Proposal Create Input
 */
export interface IProposalCreateInput extends IProposalBaseCreateInput, IOrganizationContactEntityMutationInput {}

/**
 * Proposal Find Input
 */
export interface IProposalFindInput extends Omit<
	IProposalBase,
	'jobPostLink' | 'jobPostContent' | 'proposalContent' | 'jobPostUrl'
> {}

/**
 * A proposal next to another in the proposals list: its id, and the dates the list sorts by.
 */
export type IProposalNeighbour = Pick<IProposal, 'id' | 'valueDate' | 'createdAt'>;

/**
 * The proposals just before and just after one proposal in the proposals list. The list sorts by
 * `valueDate` (newest first), then `createdAt` (newest first), then `id`. Each side is `null` when
 * there is no proposal on that side.
 */
export interface IProposalNeighbours {
	previous: IProposalNeighbour | null;
	next: IProposalNeighbour | null;
}

/**
 * Optional filter for looking up a proposal's neighbours: the employee whose proposals the list
 * shows, when one is selected in the header.
 */
export interface IProposalNeighboursFindInput {
	employeeId?: ID;
}

/**
 * Proposal View Model
 */
export interface IProposalViewModel
	extends IRelationalOrganizationContact, IEmployeeEntityInput, Partial<IProposalBase> {
	valueDate?: Date;
	jobPostLink?: string;
	author?: IEmployee;
}
