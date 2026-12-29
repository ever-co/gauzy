import { BaseEntityEnum } from './base-entity.model';
import { CONTACT_BUYER_BUYING_ROLES, ContactBuyerRole, IContactBuyer } from './contact-buyer.model';
import { IContact } from './contact.model';
import { DealHealthState, isDealHealthState } from './crm-assist.model';
import {
	CrmContractChainKind,
	CrmContractFulfilment,
	CrmContractPartyType,
	CrmContractSignerRole,
	CrmContractSourceType,
	CrmContractStatus,
	isCrmContractStatus,
	isSignedCrmContractStatus
} from './crm-contract.model';
import {
	CrmLineOwnerType,
	CrmLineRecurrence,
	DealLinkRole,
	DealOutcome,
	DealOutcomeItemKind,
	isDealOutcome
} from './crm-deal.model';
import { CrmDuplicateRule, isCrmDuplicateRule } from './crm-duplicate.model';
import { LeadQualification, LeadTemperature, isLead, isLeadQualification, isLeadTemperature } from './crm-lead.model';
import { ContactChannelKind, EmployeeBand, isCrmOrganization, isCrmPerson } from './crm-party.model';
import {
	CrmActorType,
	CrmStageRecordType,
	PipelineKind,
	PipelineStageKind,
	isClosedPipelineStageKind,
	isPipelineKind,
	isPipelineStageKind
} from './crm-pipeline.model';
import {
	CrmListAppliesTo,
	CrmListKind,
	CrmSettingKey,
	ICrmSettings,
	isCrmListKind,
	isCrmSettingKey
} from './crm-settings.model';
import { IDeal, IDealCreateInput } from './deal.model';
import { ContactType, IOrganizationContact } from './organization-contact.model';
import { IPipelineStage } from './pipeline-stage.model';
import { IPipeline } from './pipeline.model';
import { RuleOwnerType } from './rule.model';

const ID = '6f1c2a40-0000-4000-8000-000000000001';

/** The longest value of an enum, which has to fit the column that stores it. */
function longestValue(values: Record<string, string>): number {
	return Math.max(...Object.values(values).map((value) => value.length));
}

describe('CRM contracts', () => {
	describe('the values stored in a column', () => {
		it.each([
			['a lead temperature', LeadTemperature, 8],
			['a qualification', LeadQualification, 16],
			['an employee band', EmployeeBand, 16],
			['a deal outcome', DealOutcome, 8],
			['a pipeline kind', PipelineKind, 8],
			['a stage kind', PipelineStageKind, 8],
			['a list', CrmListKind, 24],
			['what a list item applies to', CrmListAppliesTo, 8],
			['the kind of a stage record', CrmStageRecordType, 8],
			['the actor of a change', CrmActorType, 12],
			['the kind of a contact channel', ContactChannelKind, 12],
			['the owner of a line', CrmLineOwnerType, 8],
			['the recurrence of a line', CrmLineRecurrence, 12],
			['the kind of an outcome item', DealOutcomeItemKind, 24],
			['the role of a record link', DealLinkRole, 32],
			['a health state', DealHealthState, 8],
			['the party of a contract', CrmContractPartyType, 12],
			['the source of a contract', CrmContractSourceType, 24],
			['how a contract follows another', CrmContractChainKind, 12],
			['a contract status', CrmContractStatus, 20],
			['the fulfilment of a contract', CrmContractFulfilment, 16],
			['the role of a signer', CrmContractSignerRole, 12]
		])('keeps %s within the length of its column', (_name, values, length) => {
			expect(longestValue(values)).toBeLessThanOrEqual(length);
		});

		it.each([
			['a lead temperature', isLeadTemperature, LeadTemperature],
			['a qualification', isLeadQualification, LeadQualification],
			['a deal outcome', isDealOutcome, DealOutcome],
			['a pipeline kind', isPipelineKind, PipelineKind],
			['a stage kind', isPipelineStageKind, PipelineStageKind],
			['a duplicate rule', isCrmDuplicateRule, CrmDuplicateRule],
			['a health state', isDealHealthState, DealHealthState],
			['a contract status', isCrmContractStatus, CrmContractStatus],
			['a setting key', isCrmSettingKey, CrmSettingKey],
			['a list', isCrmListKind, CrmListKind]
		])('recognizes %s and nothing else', (_name, guard: (value: unknown) => boolean, values) => {
			for (const value of Object.values(values)) {
				expect(guard(value)).toBe(true);
				expect(guard(value.toLowerCase())).toBe(false);
			}
			for (const other of ['', 'OTHER', null, undefined, 0, {}, [Object.values(values)[0]]]) {
				expect(guard(other)).toBe(false);
			}
		});
	});

	describe('stages', () => {
		it('closes a record in a won or a lost stage only', () => {
			expect(isClosedPipelineStageKind(PipelineStageKind.WON)).toBe(true);
			expect(isClosedPipelineStageKind(PipelineStageKind.LOST)).toBe(true);
			expect(isClosedPipelineStageKind(PipelineStageKind.OPEN)).toBe(false);
			expect(isClosedPipelineStageKind(PipelineStageKind.ON_HOLD)).toBe(false);
		});

		it('takes a stage without a kind as an open one', () => {
			expect(isClosedPipelineStageKind(undefined)).toBe(false);
			expect(isClosedPipelineStageKind(null)).toBe(false);
		});
	});

	describe('parties', () => {
		it('recognizes a lead by its contact type', () => {
			expect(isLead({ contactType: ContactType.LEAD })).toBe(true);
			expect(isLead({ contactType: ContactType.CLIENT })).toBe(false);
			expect(isLead({ contactType: ContactType.CUSTOMER })).toBe(false);
			expect(isLead(undefined)).toBe(false);
		});

		it('tells an organization from a person by the party kind, and takes neither for the other', () => {
			expect([isCrmOrganization({ partyKind: 'COMPANY' }), isCrmPerson({ partyKind: 'COMPANY' })]).toEqual([
				true,
				false
			]);
			expect([isCrmOrganization({ partyKind: 'INDIVIDUAL' }), isCrmPerson({ partyKind: 'INDIVIDUAL' })]).toEqual([
				false,
				true
			]);
			expect([isCrmOrganization({}), isCrmPerson({}), isCrmOrganization(null), isCrmPerson(null)]).toEqual([
				false,
				false,
				false,
				false
			]);
		});
	});

	describe('contracts', () => {
		it('locks the terms of a contract from its signature on', () => {
			const locked = Object.values(CrmContractStatus).filter(isSignedCrmContractStatus);

			expect(locked).toEqual([
				CrmContractStatus.SIGNED,
				CrmContractStatus.ACTIVE,
				CrmContractStatus.EXPIRED,
				CrmContractStatus.TERMINATED
			]);
		});
	});

	describe('settings', () => {
		it('names every setting under the crm prefix, once', () => {
			const keys = Object.values(CrmSettingKey);

			expect(keys.every((key) => /^crm\.[a-z][A-Za-z]*$/.test(key))).toBe(true);
			expect(new Set(keys).size).toBe(keys.length);
		});

		it('types the value of a key', () => {
			const settings: Pick<ICrmSettings, CrmSettingKey.DUPLICATE_RULE | CrmSettingKey.OPEN_CRM_PAGES> = {
				'crm.duplicateRule': CrmDuplicateRule.WARN,
				'crm.openCrmPages': false
			};

			expect(settings[CrmSettingKey.DUPLICATE_RULE]).toBe('WARN');
			expect(settings[CrmSettingKey.OPEN_CRM_PAGES]).toBe(false);
		});
	});

	describe('the members of a company', () => {
		it('keeps a mere contact out of the buying roles, and every other role in', () => {
			expect(CONTACT_BUYER_BUYING_ROLES).not.toContain(ContactBuyerRole.CONTACT);
			expect([...CONTACT_BUYER_BUYING_ROLES, ContactBuyerRole.CONTACT].sort()).toEqual(
				Object.values(ContactBuyerRole).sort()
			);
			expect(Object.isFrozen(CONTACT_BUYER_BUYING_ROLES)).toBe(true);
		});

		it('fits the role column', () => {
			expect(longestValue(ContactBuyerRole)).toBeLessThanOrEqual(16);
		});
	});

	describe('the values added to shared enums', () => {
		it('names deals and contracts as records, and lead scoring as a rule owner', () => {
			expect(BaseEntityEnum.Deal).toBe('Deal');
			expect(BaseEntityEnum.CrmContract).toBe('CrmContract');
			expect(RuleOwnerType.CRM_SCORE).toBe('CRM_SCORE');
		});
	});

	describe('the fields added to existing contracts', () => {
		it('keeps records written before the CRM valid, with none of the new fields', () => {
			const stage: IPipelineStage = {
				id: ID,
				name: 'Contacted',
				description: '',
				index: 1,
				pipelineId: ID,
				pipeline: undefined
			};
			const pipeline: IPipeline = { name: 'Sales', description: '', stages: [stage] };
			const deal: IDeal = { title: 'Renewal', probability: 3, stage, stageId: ID };
			const contact: IOrganizationContact = {
				name: 'Acme',
				contactType: ContactType.CLIENT,
				primaryEmail: 'office@acme.example',
				primaryPhone: ''
			};
			const membership: IContactBuyer = {
				companyCustomerId: ID,
				buyerCustomerId: ID,
				role: ContactBuyerRole.PURCHASER
			};

			expect([pipeline.kind, stage.kind, deal.outcome, contact.leadStageId, membership.isPrimary]).toEqual(
				Array(5).fill(undefined)
			);
		});

		it('takes the CRM fields on each record', () => {
			const contact: Partial<IOrganizationContact> = {
				leadStageId: ID,
				qualification: LeadQualification.QUALIFIED,
				employeeBand: EmployeeBand.FROM_51_TO_200,
				annualRevenue: '1250000.5',
				socialLinks: [{ network: 'linkedin', url: 'https://social.example/acme' }],
				intake: { medium: 'referral', landingPage: '/pricing' }
			};
			const person: IContact = { firstName: 'Ana', middleName: 'Luz', lastName: 'Ruiz', salutationId: ID };
			const deal: Partial<IDeal> = {
				amount: '18000',
				currency: 'EUR',
				outcome: DealOutcome.WON,
				expectedCloseDate: '2027-03-31'
			};

			expect([contact.leadStageId, person.salutationId]).toEqual([ID, ID]);
			expect(deal.outcome).toBe('WON');
		});

		it('keeps them out of what the existing create route of a deal takes', () => {
			const input: IDealCreateInput = {
				title: 'Renewal',
				probability: 3,
				stage: undefined,
				stageId: ID,
				// @ts-expect-error the outcome is written by the CRM only
				outcome: DealOutcome.WON
			};

			expect(input.title).toBe('Renewal');
		});
	});
});
