const mockListen = jest.fn();

jest.mock('express', () => {
	const express = () => ({ use: jest.fn(), listen: mockListen });
	// Marked as an ES module so that `import * as express` answers the function itself, whatever the interop setting
	return Object.assign(express, { __esModule: true, static: jest.fn() });
});
jest.mock('../interfaces', () => ({}));
jest.mock('../config', () => ({ LOCAL_SERVER_UPDATE_CONFIG: { PORT: 11999, FOLDER_PATH: '/updates' } }));

import { UpdateStaticServer } from './update-static-server';

describe('UpdateStaticServer', () => {
	it('listens on this computer only, on the port the updater reads', () => {
		UpdateStaticServer.instance.start();

		expect(mockListen).toHaveBeenCalledWith(11999, 'localhost', expect.any(Function));
	});
});
