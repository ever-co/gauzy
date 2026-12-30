/**
 * The share clause of the lists, the counts and the search, run on a real SQLite database next to the pure predicate
 * the single-document checks use: whatever the level of a share, both must give the same answer.
 *
 * `@gauzy/core` is its SQL helper alone here: its barrel boots the whole application graph.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/database.helper'));

import { DocumentShareAccessEnum, DocumentVisibilityEnum } from '@gauzy/contracts';
import { DataSource } from 'typeorm';
import { IDocumentAccessShare, isDocumentReadable } from './document-access.predicate';
import { buildShareGrantExistsSql } from './document-access.sql';

const TENANT = 'tenant-acme';
const CREATOR = 'user-creator';
const EMPLOYEE = 'employee-reader';
const TEAM = 'team-alpha';

describe('the share clause of the document queries', () => {
	let dataSource: DataSource;

	beforeAll(async () => {
		dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:', synchronize: false });
		await dataSource.initialize();
		await dataSource.query(`CREATE TABLE "document" ("id" varchar PRIMARY KEY NOT NULL)`);
		await dataSource.query(
			`CREATE TABLE "document_share" ("documentId" varchar NOT NULL, "tenantId" varchar, "employeeId" varchar,
			"teamId" varchar, "access" varchar(16) NOT NULL DEFAULT ('VIEW'), "deletedAt" datetime)`
		);
		await dataSource.query(
			`CREATE TABLE "organization_team_employee" ("organizationTeamId" varchar NOT NULL,
			"employeeId" varchar NOT NULL, "deletedAt" datetime)`
		);
		await dataSource.query(
			`INSERT INTO "organization_team_employee" ("organizationTeamId", "employeeId") VALUES (?, ?)`,
			[TEAM, EMPLOYEE]
		);
	});

	afterAll(() => dataSource.destroy());

	/** Shares a document once per target, and tells whether the query lists it and whether the predicate reads it. */
	const answersFor = async (documentId: string, shares: IDocumentAccessShare[]) => {
		await dataSource.query(`INSERT INTO "document" ("id") VALUES (?)`, [documentId]);
		for (const { employeeId, teamId, access } of shares) {
			await dataSource.query(
				`INSERT INTO "document_share" ("documentId", "tenantId", "employeeId", "teamId", "access")
				VALUES (?, ?, ?, ?, ?)`,
				[documentId, TENANT, employeeId ?? null, teamId ?? null, access]
			);
		}
		const listed = await dataSource
			.createQueryBuilder()
			.select('document.id', 'id')
			.from('document', 'document')
			.where('document.id = :documentId', { documentId })
			.andWhere(buildShareGrantExistsSql('document'), { shareEmployeeId: EMPLOYEE, shareTenantId: TENANT })
			.getRawMany();
		const readable = isDocumentReadable(
			{ createdByUserId: CREATOR, visibility: DocumentVisibilityEnum.PRIVATE, shares },
			{ userId: 'user-reader', employeeId: EMPLOYEE, teamIds: [TEAM], hasReadPermission: true }
		);
		return { listed: listed.length > 0, readable };
	};

	it.each([
		[DocumentShareAccessEnum.VIEW, true],
		[DocumentShareAccessEnum.COMMENT, true],
		[DocumentShareAccessEnum.EDIT, true],
		[DocumentShareAccessEnum.UPLOAD, false],
		[DocumentShareAccessEnum.MANAGE, false]
	])('answers as the predicate does for a share at %s', async (access, expected) => {
		const answers = { listed: expected, readable: expected };

		expect(await answersFor(`to-the-employee-${access}`, [{ employeeId: EMPLOYEE, access }])).toEqual(answers);
		expect(await answersFor(`to-the-team-${access}`, [{ teamId: TEAM, access }])).toEqual(answers);
	});

	it('lists a document whose other share grants reading', async () => {
		const shares = [
			{ employeeId: EMPLOYEE, access: DocumentShareAccessEnum.MANAGE },
			{ teamId: TEAM, access: DocumentShareAccessEnum.VIEW }
		];

		expect(await answersFor('shared-twice', shares)).toEqual({ listed: true, readable: true });
	});
});
