/**
 * The console binds the sign-in facts port for the core user list routes. `@gauzy/core` is replaced by stand-in
 * modules shaped like the kernel's: the user module declares a consumer that injects the port optionally, as the
 * core list controllers do, and is itself imported by the console's global module, as the real one is.
 */
jest.mock('@gauzy/core', () => {
	const { Inject, Injectable, Module, Optional } = jest.requireActual('@nestjs/common');

	class UserService {}
	class EmployeeService {}
	class InviteService {}
	class FeatureService {}

	class UserListConsumer {
		constructor(readonly facts?: unknown) {}
	}
	Inject('USER_SIGN_IN_FACTS')(UserListConsumer, undefined, 0);
	Optional()(UserListConsumer, undefined, 0);
	Injectable()(UserListConsumer);

	class UserModule {}
	Module({ providers: [UserService, UserListConsumer], exports: [UserService, UserListConsumer] })(UserModule);
	class EmployeeModule {}
	Module({ providers: [EmployeeService], exports: [EmployeeService] })(EmployeeModule);
	class InviteModule {}
	Module({ providers: [InviteService], exports: [InviteService] })(InviteModule);
	class FeatureModule {}
	Module({ providers: [FeatureService], exports: [FeatureService] })(FeatureModule);

	return {
		UserService,
		EmployeeService,
		InviteService,
		FeatureService,
		UserListConsumer,
		UserModule,
		EmployeeModule,
		InviteModule,
		FeatureModule
	};
});

import { Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { USER_SIGN_IN_FACTS } from '@gauzy/contracts';
import * as core from '@gauzy/core';
import { AdminUserFactsService } from './admin-user-facts.service';
import { AdminUsersModule } from './admin-users.module';

const kernel = core as unknown as { UserModule: Type; UserListConsumer: Type<{ facts?: unknown }> };

describe('AdminUsersModule', () => {
	it('answers the port the core user list routes inject, from a module those routes never import', async () => {
		const app = await Test.createTestingModule({ imports: [kernel.UserModule, AdminUsersModule] }).compile();

		const consumer = app.get(kernel.UserListConsumer);

		expect(consumer.facts).toBeInstanceOf(AdminUserFactsService);
		expect(app.get(USER_SIGN_IN_FACTS)).toBe(app.get(AdminUserFactsService));
		await app.close();
	});

	it('leaves the port unbound where the console is not loaded, so the lists answer as before', async () => {
		const app = await Test.createTestingModule({ imports: [kernel.UserModule] }).compile();

		expect(app.get(kernel.UserListConsumer).facts).toBeUndefined();
		await app.close();
	});
});
