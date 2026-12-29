import { EmployeeEducation } from './employee-education.entity';
import { EmployeeEmergencyContact } from './employee-emergency-contact.entity';
import { EmployeeExternalId } from './employee-external-id.entity';
import { EmployeeGroup } from './employee-group.entity';
import { EmployeeGroupMember } from './employee-group-member.entity';
import { EmployeeHrProfile } from './employee-hr-profile.entity';
import { EmployeePersonalDetail } from './employee-personal-detail.entity';
import { EmployeePreviousEmployment } from './employee-previous-employment.entity';
import { EmployeeSkillRating } from './employee-skill-rating.entity';
import { HrApprover } from './hr-approver.entity';
import { HrPositionSkill } from './hr-position-skill.entity';
import { OrganizationBranch } from './organization-branch.entity';

export * from './employee-education.entity';
export * from './employee-emergency-contact.entity';
export * from './employee-external-id.entity';
export * from './employee-group.entity';
export * from './employee-group-member.entity';
export * from './employee-hr-profile.entity';
export * from './employee-personal-detail.entity';
export * from './employee-previous-employment.entity';
export * from './employee-skill-rating.entity';
export * from './hr-approver.entity';
export * from './hr-position-skill.entity';
export * from './organization-branch.entity';

/**
 * The entities of the HR record, each after the ones it references: a tenant import writes them in this order.
 */
export const HR_LIFECYCLE_ENTITIES = [
	OrganizationBranch,
	EmployeeHrProfile,
	EmployeePersonalDetail,
	EmployeeEmergencyContact,
	EmployeeEducation,
	EmployeePreviousEmployment,
	EmployeeExternalId,
	EmployeeGroup,
	EmployeeGroupMember,
	HrApprover,
	HrPositionSkill,
	EmployeeSkillRating
] as const;
