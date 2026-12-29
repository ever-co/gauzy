/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service: the entity graph has to finish
 * initializing before the services (and the repositories they import) are evaluated.
 */
import '../core/entities/internal';
import { instanceToPlain } from 'class-transformer';
import { LanguagesEnum } from '@gauzy/contracts';
import { MultiORMEnum } from '../core/utils';
import { AuthService } from './auth.service';

/**
 * Under `DB_ORM=mikro-orm` a registration stored the account and then answered 500 "Maximum call stack size
 * exceeded": it handed over the loaded entity itself, whose way back to its entity manager has no end for the
 * serializer every answer goes through.
 */

const USER_ID = '69000000-0000-4000-8000-000000000001';
const TENANT_ID = '69000000-0000-4000-8000-00000000000a';

/** A context every object of which leads to a new one, as walking an entity manager does. */
function endlessContext(): object {
	return Object.defineProperty({}, 'next', { enumerable: true, get: endlessContext });
}

/** A user as MikroORM loads it: its columns, its context, and `toJSON()` for the columns alone. */
class LoadedUser {
	readonly id = USER_ID;
	readonly email = 'alma@example.com';
	readonly emailVerifiedAt = new Date();
	readonly context = endlessContext();

	toJSON() {
		const { id, email, emailVerifiedAt } = this;
		return { id, email, emailVerifiedAt };
	}
}

function buildService(): AuthService {
	const service: any = Object.create(AuthService.prototype);
	service.ormType = MultiORMEnum.MikroORM;
	service.mikroOrmUserRepository = {
		create: jest.fn(() => new LoadedUser()),
		persistAndFlush: jest.fn().mockResolvedValue(undefined),
		nativeUpdate: jest.fn().mockResolvedValue(1),
		findOne: jest.fn(async () => new LoadedUser())
	};
	service.passwordHashService = { hash: jest.fn(async () => '$2b$10$server-side') };
	service.userOrganizationService = { addUserToOrganization: jest.fn().mockResolvedValue(undefined) };
	service.emailConfirmationService = { sendEmailVerification: jest.fn() };
	service.emailService = { welcomeUser: jest.fn() };
	service.eventBus = { publish: jest.fn().mockResolvedValue(undefined) };
	service.termsAcceptanceService = {
		assertClaimsArePublished: jest.fn(),
		record: jest.fn().mockResolvedValue(undefined)
	};
	service.commandBus = { execute: jest.fn() };
	service.userService = { findOneByIdString: jest.fn() };
	service.logger = { error: jest.fn(), warn: jest.fn() };
	return service;
}

describe('AuthService.register under MikroORM', () => {
	it('answers the account itself, which the serializer of every answer can walk', async () => {
		const answered = await buildService().register(
			{
				user: { firstName: 'Alma', email: 'alma@example.com', tenant: { id: TENANT_ID } },
				password: 'correct-horse'
			} as any,
			LanguagesEnum.ENGLISH
		);

		expect(instanceToPlain(answered)).toMatchObject({ id: USER_ID, email: 'alma@example.com' });
	});
});
