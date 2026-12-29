import {
	DOCS_CONTENT_SCANNERS,
	DOCS_FILE_STORE,
	DOCS_LEGAL_HOLDS,
	DOCS_PREVIEW_CONVERTER,
	DOCS_PUBLIC_LINK_SOURCE,
	DOCS_RECORD_FILES,
	DOCS_STORAGE_RESERVATIONS,
	DocumentFilingKindEnum,
	DocumentLinkAccessActionEnum,
	DocumentLinkAccessEnum,
	DocumentNetworkDriveModeEnum,
	DocumentRetentionAnchorEnum,
	DocumentRetentionEndActionEnum,
	DocumentStorageScopeEnum,
	DocumentUploadSessionStatusEnum
} from './document-drive.model';
import {
	DOCUMENT_HUB_KINDS,
	DOCUMENT_HUB_SHARE_ACCESS,
	DOCUMENT_HUB_SOURCES,
	DocumentKindEnum,
	DocumentReviewReasonEnum,
	DocumentShareAccessEnum,
	DocumentSourceEnum,
	DocumentVersionSourceEnum
} from './document.model';
import { EmployeeSettingTypeEnum } from './employee-settings.model';
import { FeatureEnum } from './feature.model';

/** The values are stored in columns and sent over the API, so each is stated here as a literal. */
describe('the drive contracts', () => {
	it('keep every value the Documents hub stores today, and add those of the drive', () => {
		expect(DocumentKindEnum).toEqual({ FOLDER: 'FOLDER', PAGE: 'PAGE', FILE: 'FILE', LINK: 'LINK' });
		expect(DocumentShareAccessEnum).toEqual({
			VIEW: 'VIEW',
			COMMENT: 'COMMENT',
			EDIT: 'EDIT',
			UPLOAD: 'UPLOAD',
			MANAGE: 'MANAGE'
		});
		expect(DocumentReviewReasonEnum).toEqual({
			EXTRACTION_FAILED: 'extraction-failed',
			LOW_CONFIDENCE: 'low-confidence',
			AI_GENERATED: 'ai-generated',
			MANUAL: 'manual',
			GUEST_UPLOAD: 'guest-upload'
		});
		expect(DocumentSourceEnum).toEqual({
			UPLOAD: 'UPLOAD',
			EDITOR: 'EDITOR',
			CHAT: 'CHAT',
			EMAIL: 'EMAIL',
			INTEGRATION: 'INTEGRATION',
			SYSTEM: 'SYSTEM',
			IMPORT: 'IMPORT',
			GUEST: 'GUEST'
		});
		expect(EmployeeSettingTypeEnum).toEqual({
			NORMAL: 'Normal',
			TASK_VIEWS: 'Task-View',
			CUSTOM: 'Custom',
			DOCS_VIEWS: 'Docs-View'
		});
		expect(FeatureEnum.FEATURE_DRIVE).toBe('FEATURE_DRIVE');
	});

	it('name what the hub creates, lists and grants without the drive: the values it had before', () => {
		expect(DOCUMENT_HUB_KINDS).toEqual(['FOLDER', 'PAGE', 'FILE']);
		expect(DOCUMENT_HUB_SOURCES).toEqual(['UPLOAD', 'EDITOR', 'CHAT', 'EMAIL', 'INTEGRATION', 'SYSTEM', 'IMPORT']);
		expect(DOCUMENT_HUB_SHARE_ACCESS).toEqual(['VIEW', 'COMMENT', 'EDIT']);
	});

	it('fit the columns the values are kept in', () => {
		const widths: Array<[number, Record<string, string>]> = [
			[16, DocumentShareAccessEnum],
			[16, DocumentVersionSourceEnum],
			[12, DocumentLinkAccessActionEnum],
			[12, DocumentUploadSessionStatusEnum],
			[10, DocumentRetentionAnchorEnum],
			[8, DocumentRetentionEndActionEnum],
			[10, DocumentFilingKindEnum],
			[6, DocumentStorageScopeEnum]
		];

		for (const [width, values] of widths) {
			expect(Object.values(values).filter((value) => value.length > width)).toEqual([]);
		}
	});

	it('state the levels of a public link and the modes of the network drive', () => {
		expect(Object.values(DocumentLinkAccessEnum)).toEqual(['VIEW', 'UPLOAD', 'VIEW_UPLOAD']);
		expect(Object.values(DocumentNetworkDriveModeEnum)).toEqual(['OFF', 'READ_ONLY', 'READ_WRITE']);
	});

	it('give each port a token of its own, named as its constant', () => {
		const tokens = {
			DOCS_FILE_STORE,
			DOCS_STORAGE_RESERVATIONS,
			DOCS_RECORD_FILES,
			DOCS_PUBLIC_LINK_SOURCE,
			DOCS_LEGAL_HOLDS,
			DOCS_PREVIEW_CONVERTER,
			DOCS_CONTENT_SCANNERS
		};

		for (const [name, token] of Object.entries(tokens)) {
			expect(token).toBe(name);
		}
	});
});
