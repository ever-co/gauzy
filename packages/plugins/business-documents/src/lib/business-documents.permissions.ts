import { PermissionsEnum } from '@gauzy/contracts';
import { PluginPermissionContribution } from '@gauzy/plugin';

/**
 * A permission value this plugin declares, as the platform permission enum. The enum is extended with
 * these values when the plugin is registered; the string is the same in both places.
 *
 * @param value The permission value.
 * @returns The value, as the platform permission enum.
 */
function permission(value: string): PermissionsEnum {
	return value as unknown as PermissionsEnum;
}

/**
 * The permission values the engine's routes are guarded with.
 *
 * Series and their counters are the platform's numbering, so they keep its own pair rather than a
 * second one. The engine's keys never replace an owner's: confirming, cancelling or amending a document
 * also needs the permission its type registered.
 */
export const BusinessDocumentsPermissions = {
	/** Read registered types, documents, their flow, history and reports. */
	BUSINESS_DOCUMENTS_VIEW: permission('BUSINESS_DOCUMENTS_VIEW'),
	/** Void a reserved, unused number with a reason. */
	BUSINESS_DOCUMENTS_NUMBER_VOID: permission('BUSINESS_DOCUMENTS_NUMBER_VOID'),
	/** Give an explicit number in a series that is not gap-free. */
	BUSINESS_DOCUMENTS_NUMBER_OVERRIDE: permission('BUSINESS_DOCUMENTS_NUMBER_OVERRIDE'),
	/** Set over- and under-fulfilment tolerances. */
	BUSINESS_DOCUMENTS_TOLERANCE_EDIT: permission('BUSINESS_DOCUMENTS_TOLERANCE_EDIT'),
	/** Confirm a document above its tolerance, with a reason. */
	BUSINESS_DOCUMENTS_TOLERANCE_OVERRIDE: permission('BUSINESS_DOCUMENTS_TOLERANCE_OVERRIDE'),
	/** Close and reopen lines of a confirmed document. */
	BUSINESS_DOCUMENTS_LINE_CLOSE: permission('BUSINESS_DOCUMENTS_LINE_CLOSE'),
	/** Propose, submit and withdraw a change set. */
	BUSINESS_DOCUMENTS_CHANGE_REQUEST: permission('BUSINESS_DOCUMENTS_CHANGE_REQUEST'),
	/** Approve or reject a change set when no approval workflow decides it. */
	BUSINESS_DOCUMENTS_CHANGE_APPROVE: permission('BUSINESS_DOCUMENTS_CHANGE_APPROVE'),
	/** Create, pause, resume and run recurrences. */
	BUSINESS_DOCUMENTS_RECURRENCE_MANAGE: permission('BUSINESS_DOCUMENTS_RECURRENCE_MANAGE'),
	/** Start, follow and retry bulk runs. */
	BUSINESS_DOCUMENTS_BULK_RUN: permission('BUSINESS_DOCUMENTS_BULK_RUN'),
	/** Edit the organization's policy of each document type. */
	BUSINESS_DOCUMENTS_POLICY_EDIT: permission('BUSINESS_DOCUMENTS_POLICY_EDIT'),
	/** Read numbering series and their counters. */
	SEQUENCES_VIEW: PermissionsEnum.SEQUENCES_VIEW,
	/** Write series, move a counter forward or restart it. */
	SEQUENCES_EDIT: PermissionsEnum.SEQUENCES_EDIT
} as const;

const ADMINISTRATORS = ['SUPER_ADMIN', 'ADMIN'];
const MANAGERS = [...ADMINISTRATORS, 'MANAGER'];
const DOCUMENT_EDITORS = [...MANAGERS, 'DATA_ENTRY'];
const READERS = [...DOCUMENT_EDITORS, 'VIEWER'];

/**
 * The permission catalogue this plugin contributes to the platform role model. A new tenant's roles get
 * the grants `defaultFor` names; a tenant that exists when this package's migrations run receives them
 * from their grant step, which leaves a grant a tenant administrator decided as it is.
 */
export const BUSINESS_DOCUMENTS_PERMISSIONS: PluginPermissionContribution[] = [
	{
		value: 'BUSINESS_DOCUMENTS_VIEW',
		label: 'View business documents',
		group: 'GENERAL',
		description:
			'Read the registered document types, the documents with their flow and history, and their reports.',
		defaultFor: READERS
	},
	{
		value: 'BUSINESS_DOCUMENTS_NUMBER_VOID',
		label: 'Void document numbers',
		group: 'ADMINISTRATION',
		description: 'Void a reserved number that no document uses, with a reason the number audit shows.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: 'BUSINESS_DOCUMENTS_NUMBER_OVERRIDE',
		label: 'Give document numbers by hand',
		group: 'ADMINISTRATION',
		description: 'Give an explicit number on create or import in a series that is not gap-free.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: 'BUSINESS_DOCUMENTS_TOLERANCE_EDIT',
		label: 'Edit tolerances',
		group: 'ADMINISTRATION',
		description: 'Set the over- and under-fulfilment tolerances of deliveries, receipts and billing.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: 'BUSINESS_DOCUMENTS_TOLERANCE_OVERRIDE',
		label: 'Confirm above tolerance',
		group: 'GENERAL',
		description: 'Confirm a document that exceeds its tolerance, with a reason the history and the flow show.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: 'BUSINESS_DOCUMENTS_LINE_CLOSE',
		label: 'Close document lines',
		group: 'GENERAL',
		description: 'Close the remaining quantity of lines of a confirmed document, and reopen them.',
		defaultFor: MANAGERS
	},
	{
		value: 'BUSINESS_DOCUMENTS_CHANGE_REQUEST',
		label: 'Request changes to confirmed documents',
		group: 'GENERAL',
		description: 'Propose, submit and withdraw a change set on a confirmed document.',
		defaultFor: DOCUMENT_EDITORS
	},
	{
		value: 'BUSINESS_DOCUMENTS_CHANGE_APPROVE',
		label: 'Approve changes to confirmed documents',
		group: 'GENERAL',
		description: 'Approve or reject a change set when no approval workflow decides it for the type.',
		defaultFor: ADMINISTRATORS
	},
	{
		value: 'BUSINESS_DOCUMENTS_RECURRENCE_MANAGE',
		label: 'Manage recurring documents',
		group: 'GENERAL',
		description: 'Set a document to repeat, pause, resume and run its recurrence.',
		defaultFor: MANAGERS
	},
	{
		value: 'BUSINESS_DOCUMENTS_BULK_RUN',
		label: 'Run bulk document creation',
		group: 'GENERAL',
		description: 'Create the next documents of many sources at once, follow the run and retry its failed items.',
		defaultFor: MANAGERS
	},
	{
		value: 'BUSINESS_DOCUMENTS_POLICY_EDIT',
		label: 'Edit document type policies',
		group: 'ADMINISTRATION',
		description:
			'Set the change approval of each document type and turn on the rules of the types that existed before business documents.',
		defaultFor: ADMINISTRATORS
	}
];
