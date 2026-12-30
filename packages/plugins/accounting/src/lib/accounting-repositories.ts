import { MikroOrmLedgerBookRepository } from './book/repository/mikro-orm-ledger-book.repository';
import { TypeOrmLedgerBookRepository } from './book/repository/type-orm-ledger-book.repository';
import { MikroOrmFiscalPeriodRepository } from './calendar/repository/mikro-orm-fiscal-period.repository';
import { MikroOrmFiscalYearRepository } from './calendar/repository/mikro-orm-fiscal-year.repository';
import { TypeOrmFiscalPeriodRepository } from './calendar/repository/type-orm-fiscal-period.repository';
import { TypeOrmFiscalYearRepository } from './calendar/repository/type-orm-fiscal-year.repository';
import { MikroOrmLedgerAccountCategoryRepository } from './chart/repository/mikro-orm-ledger-account-category.repository';
import { MikroOrmLedgerAccountDesignationRepository } from './chart/repository/mikro-orm-ledger-account-designation.repository';
import { MikroOrmLedgerAccountRepository } from './chart/repository/mikro-orm-ledger-account.repository';
import { TypeOrmLedgerAccountCategoryRepository } from './chart/repository/type-orm-ledger-account-category.repository';
import { TypeOrmLedgerAccountDesignationRepository } from './chart/repository/type-orm-ledger-account-designation.repository';
import { TypeOrmLedgerAccountRepository } from './chart/repository/type-orm-ledger-account.repository';
import { MikroOrmAccountingProfileRepository } from './profile/repository/mikro-orm-accounting-profile.repository';
import { TypeOrmAccountingProfileRepository } from './profile/repository/type-orm-accounting-profile.repository';
import { MikroOrmChartTemplateRepository } from './template/repository/mikro-orm-chart-template.repository';
import { TypeOrmChartTemplateRepository } from './template/repository/type-orm-chart-template.repository';

/** The TypeORM and the MikroORM repository of each entity of the plugin. */
export const ACCOUNTING_REPOSITORIES = [
	TypeOrmAccountingProfileRepository,
	MikroOrmAccountingProfileRepository,
	TypeOrmLedgerAccountCategoryRepository,
	MikroOrmLedgerAccountCategoryRepository,
	TypeOrmLedgerAccountRepository,
	MikroOrmLedgerAccountRepository,
	TypeOrmLedgerAccountDesignationRepository,
	MikroOrmLedgerAccountDesignationRepository,
	TypeOrmChartTemplateRepository,
	MikroOrmChartTemplateRepository,
	TypeOrmFiscalYearRepository,
	MikroOrmFiscalYearRepository,
	TypeOrmFiscalPeriodRepository,
	MikroOrmFiscalPeriodRepository,
	TypeOrmLedgerBookRepository,
	MikroOrmLedgerBookRepository
];
