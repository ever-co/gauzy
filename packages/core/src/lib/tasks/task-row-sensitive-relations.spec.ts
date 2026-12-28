import '../core/entities/internal';

import { CallHandler, ExecutionContext, ForbiddenException, Type } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { of } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { SensitiveRelationsInterceptor } from '../core/interceptors/sensitive-relations.interceptor';
import { IssueTypeController } from './issue-type/issue-type.controller';
import { TaskPriorityController } from './priorities/priority.controller';
import { TaskRelatedIssueTypeController } from './related-issue-type/related-issue-type.controller';
import { TaskSizeController } from './sizes/size.controller';
import { TaskStatusController } from './statuses/status.controller';
import { TaskVersionController } from './versions/version.controller';
import { TaskViewController } from './views/view.controller';

const CONTROLLERS: Array<[string, Type<unknown>]> = [
	IssueTypeController,
	TaskPriorityController,
	TaskRelatedIssueTypeController,
	TaskSizeController,
	TaskStatusController,
	TaskVersionController,
	TaskViewController
].map((controller) => [controller.name, controller]);

/** The interceptors the controller declares, run over one read that asks for `relations`. */
function read(controller: Type<unknown>, relations?: unknown) {
	const interceptors: unknown[] = Reflect.getMetadata('__interceptors__', controller) ?? [];
	const context = {
		getHandler: () => controller.prototype.findById,
		getClass: () => controller,
		switchToHttp: () => ({ getRequest: () => ({ query: { relations } }) })
	} as unknown as ExecutionContext;
	const next: CallHandler = { handle: jest.fn(() => of('row')) };

	if (interceptors.includes(SensitiveRelationsInterceptor)) {
		new SensitiveRelationsInterceptor(new Reflector()).intercept(context, next);
	} else {
		next.handle();
	}
	return next.handle;
}

describe('statuses, priorities, sizes, versions, types and views are read by everyone, what they belong to is not', () => {
	let granted: PermissionsEnum[];

	beforeEach(() => {
		granted = [];
		jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission: PermissionsEnum) =>
			granted.includes(permission)
		);
	});

	afterEach(() => jest.restoreAllMocks());

	describe.each(CONTROLLERS)('%s', (_name, controller) => {
		it('answers its rows to a caller with no permission', () => {
			expect(read(controller)).toHaveBeenCalledTimes(1);
			expect(read(controller, ['organization'])).toHaveBeenCalledTimes(1);
		});

		it.each([
			['project', PermissionsEnum.ORG_PROJECT_VIEW],
			['project.members.employee.user', PermissionsEnum.ORG_PROJECT_VIEW],
			['organizationTeam', PermissionsEnum.ORG_TEAM_VIEW],
			['organizationTeam.members.employee.user', PermissionsEnum.ORG_TEAM_VIEW],
			['projectModule', PermissionsEnum.PROJECT_MODULE_READ],
			['organizationSprint', PermissionsEnum.ORG_SPRINT_VIEW]
		])('loads `%s` for a caller with %s only', (relation, permission) => {
			expect(() => read(controller, [relation])).toThrow(ForbiddenException);
			expect(() => read(controller, relation)).toThrow(ForbiddenException);

			granted = [permission];
			expect(read(controller, [relation])).toHaveBeenCalledTimes(1);
		});
	});
});
