import { MikroOrmEmployeeEducationRepository } from './mikro-orm-employee-education.repository';
import { MikroOrmEmployeeEmergencyContactRepository } from './mikro-orm-employee-emergency-contact.repository';
import { MikroOrmEmployeeExternalIdRepository } from './mikro-orm-employee-external-id.repository';
import { MikroOrmEmployeeGroupRepository } from './mikro-orm-employee-group.repository';
import { MikroOrmEmployeeGroupMemberRepository } from './mikro-orm-employee-group-member.repository';
import { MikroOrmEmployeeHrProfileRepository } from './mikro-orm-employee-hr-profile.repository';
import { MikroOrmEmployeePersonalDetailRepository } from './mikro-orm-employee-personal-detail.repository';
import { MikroOrmEmployeePreviousEmploymentRepository } from './mikro-orm-employee-previous-employment.repository';
import { MikroOrmEmployeeSkillRatingRepository } from './mikro-orm-employee-skill-rating.repository';
import { MikroOrmHrApproverRepository } from './mikro-orm-hr-approver.repository';
import { MikroOrmHrPositionSkillRepository } from './mikro-orm-hr-position-skill.repository';
import { MikroOrmOrganizationBranchRepository } from './mikro-orm-organization-branch.repository';
import { TypeOrmEmployeeEducationRepository } from './type-orm-employee-education.repository';
import { TypeOrmEmployeeEmergencyContactRepository } from './type-orm-employee-emergency-contact.repository';
import { TypeOrmEmployeeExternalIdRepository } from './type-orm-employee-external-id.repository';
import { TypeOrmEmployeeGroupRepository } from './type-orm-employee-group.repository';
import { TypeOrmEmployeeGroupMemberRepository } from './type-orm-employee-group-member.repository';
import { TypeOrmEmployeeHrProfileRepository } from './type-orm-employee-hr-profile.repository';
import { TypeOrmEmployeePersonalDetailRepository } from './type-orm-employee-personal-detail.repository';
import { TypeOrmEmployeePreviousEmploymentRepository } from './type-orm-employee-previous-employment.repository';
import { TypeOrmEmployeeSkillRatingRepository } from './type-orm-employee-skill-rating.repository';
import { TypeOrmHrApproverRepository } from './type-orm-hr-approver.repository';
import { TypeOrmHrPositionSkillRepository } from './type-orm-hr-position-skill.repository';
import { TypeOrmOrganizationBranchRepository } from './type-orm-organization-branch.repository';

export * from './mikro-orm-employee-education.repository';
export * from './mikro-orm-employee-emergency-contact.repository';
export * from './mikro-orm-employee-external-id.repository';
export * from './mikro-orm-employee-group.repository';
export * from './mikro-orm-employee-group-member.repository';
export * from './mikro-orm-employee-hr-profile.repository';
export * from './mikro-orm-employee-personal-detail.repository';
export * from './mikro-orm-employee-previous-employment.repository';
export * from './mikro-orm-employee-skill-rating.repository';
export * from './mikro-orm-hr-approver.repository';
export * from './mikro-orm-hr-position-skill.repository';
export * from './mikro-orm-organization-branch.repository';
export * from './type-orm-employee-education.repository';
export * from './type-orm-employee-emergency-contact.repository';
export * from './type-orm-employee-external-id.repository';
export * from './type-orm-employee-group.repository';
export * from './type-orm-employee-group-member.repository';
export * from './type-orm-employee-hr-profile.repository';
export * from './type-orm-employee-personal-detail.repository';
export * from './type-orm-employee-previous-employment.repository';
export * from './type-orm-employee-skill-rating.repository';
export * from './type-orm-hr-approver.repository';
export * from './type-orm-hr-position-skill.repository';
export * from './type-orm-organization-branch.repository';

/** The repositories of the HR record, one per entity and ORM. */
export const HR_LIFECYCLE_REPOSITORIES = [
	TypeOrmOrganizationBranchRepository,
	MikroOrmOrganizationBranchRepository,
	TypeOrmEmployeeHrProfileRepository,
	MikroOrmEmployeeHrProfileRepository,
	TypeOrmEmployeePersonalDetailRepository,
	MikroOrmEmployeePersonalDetailRepository,
	TypeOrmEmployeeEmergencyContactRepository,
	MikroOrmEmployeeEmergencyContactRepository,
	TypeOrmEmployeeEducationRepository,
	MikroOrmEmployeeEducationRepository,
	TypeOrmEmployeePreviousEmploymentRepository,
	MikroOrmEmployeePreviousEmploymentRepository,
	TypeOrmEmployeeExternalIdRepository,
	MikroOrmEmployeeExternalIdRepository,
	TypeOrmEmployeeGroupRepository,
	MikroOrmEmployeeGroupRepository,
	TypeOrmEmployeeGroupMemberRepository,
	MikroOrmEmployeeGroupMemberRepository,
	TypeOrmHrApproverRepository,
	MikroOrmHrApproverRepository,
	TypeOrmHrPositionSkillRepository,
	MikroOrmHrPositionSkillRepository,
	TypeOrmEmployeeSkillRatingRepository,
	MikroOrmEmployeeSkillRatingRepository
] as const;
