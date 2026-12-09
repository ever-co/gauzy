/** The platform's `tenant` table, with the columns a seed reads. */
export const CREATE_TENANT_TABLE = `CREATE TABLE "tenant" ("id" varchar PRIMARY KEY NOT NULL, "deletedAt" datetime)`;

/** The platform's `feature` catalogue table as its SQLite migrations leave it. */
export const CREATE_FEATURE_TABLE = `CREATE TABLE "feature" ("id" varchar PRIMARY KEY NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')), "name" varchar NOT NULL, "code" varchar NOT NULL, "isPaid" boolean NOT NULL DEFAULT (0), "description" varchar, "image" varchar, "link" varchar NOT NULL, "status" varchar, "icon" varchar, "parentId" varchar, "isActive" boolean DEFAULT (1), "isArchived" boolean DEFAULT (0))`;

/** The feature toggle rows, with the columns a seed and its reversal read. */
export const CREATE_FEATURE_ORGANIZATION_TABLE = `CREATE TABLE "feature_organization" ("id" varchar PRIMARY KEY NOT NULL, "tenantId" varchar, "organizationId" varchar, "featureId" varchar NOT NULL, "isEnabled" boolean NOT NULL DEFAULT (1), "deletedAt" datetime)`;
