import {
	ENV_GAUZY_DRIVE_MAX_FILE_SIZE,
	ENV_GAUZY_DRIVE_PUBLIC_LINKS_ENABLED,
	ENV_GAUZY_DRIVE_UPLOAD_PART_BYTES,
	ENV_GAUZY_DRIVE_WEBDAV_ENABLED
} from './docs.constants';
import { getDocsConfig } from './docs.config';

/** The two switches that open a surface without a sign-in are on for exactly `true` and nothing else. */
describe('drive configuration', () => {
	const KEYS = [
		ENV_GAUZY_DRIVE_PUBLIC_LINKS_ENABLED,
		ENV_GAUZY_DRIVE_WEBDAV_ENABLED,
		ENV_GAUZY_DRIVE_MAX_FILE_SIZE,
		ENV_GAUZY_DRIVE_UPLOAD_PART_BYTES
	];
	const saved: Record<string, string | undefined> = {};

	beforeEach(() => {
		for (const key of KEYS) {
			saved[key] = process.env[key];
			delete process.env[key];
		}
	});

	afterEach(() => {
		for (const key of KEYS) {
			if (saved[key] === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = saved[key];
			}
		}
	});

	it('reads the variables by their documented names', () => {
		expect(KEYS).toEqual([
			'GAUZY_DRIVE_PUBLIC_LINKS_ENABLED',
			'GAUZY_DRIVE_WEBDAV_ENABLED',
			'GAUZY_DRIVE_MAX_FILE_SIZE',
			'GAUZY_DRIVE_UPLOAD_PART_BYTES'
		]);
	});

	it('opens nothing and takes files up to 5 GiB in 8 MiB parts when nothing is configured', () => {
		expect(getDocsConfig()).toMatchObject({
			drivePublicLinksEnabled: false,
			driveWebdavEnabled: false,
			driveMaxFileSize: 5 * 1024 ** 3,
			driveUploadPartBytes: 8 * 1024 ** 2
		});
	});

	it.each(['1', 'yes', 'TRUE', 'True', ' true', 'true ', 'on', ''])('keeps both switches off for %j', (value) => {
		process.env[ENV_GAUZY_DRIVE_PUBLIC_LINKS_ENABLED] = value;
		process.env[ENV_GAUZY_DRIVE_WEBDAV_ENABLED] = value;

		expect(getDocsConfig()).toMatchObject({ drivePublicLinksEnabled: false, driveWebdavEnabled: false });
	});

	it('switches each on by itself', () => {
		process.env[ENV_GAUZY_DRIVE_PUBLIC_LINKS_ENABLED] = 'true';
		expect(getDocsConfig()).toMatchObject({ drivePublicLinksEnabled: true, driveWebdavEnabled: false });

		delete process.env[ENV_GAUZY_DRIVE_PUBLIC_LINKS_ENABLED];
		process.env[ENV_GAUZY_DRIVE_WEBDAV_ENABLED] = 'true';
		expect(getDocsConfig()).toMatchObject({ drivePublicLinksEnabled: false, driveWebdavEnabled: true });
	});

	it('reads the two sizes, and keeps the default for one that is no size', () => {
		process.env[ENV_GAUZY_DRIVE_MAX_FILE_SIZE] = '1073741824';
		process.env[ENV_GAUZY_DRIVE_UPLOAD_PART_BYTES] = '0';

		expect(getDocsConfig()).toMatchObject({ driveMaxFileSize: 1073741824, driveUploadPartBytes: 8 * 1024 ** 2 });
	});

	it('leaves the single-request upload limit as it is', () => {
		const before = getDocsConfig().maxFileSize;
		process.env[ENV_GAUZY_DRIVE_MAX_FILE_SIZE] = '1073741824';

		expect(getDocsConfig().maxFileSize).toBe(before);
	});
});
