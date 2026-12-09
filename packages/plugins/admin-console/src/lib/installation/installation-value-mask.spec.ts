import { InstallationValueKind, isSecretName, presentValue, withoutCredentials } from './installation-value-mask';

describe('isSecretName', () => {
	it.each([
		'POSTHOG_KEY',
		'posthogKey',
		'jitsuWriteKey',
		'JWT_SECRET',
		'MAIL_PASSWORD',
		'DB_PASS',
		'GITHUB_TOKEN',
		'SENTRY_DSN',
		'GAUZY_GITHUB_APP_PRIVATE_KEY',
		'DB_CONNECTION_STRING',
		'EVER_TEAMS_CLIENT_IP_SECRET'
	])('reads %s as a credential', (name) => {
		expect(isSecretName(name)).toBe(true);
	});

	it.each(['API_BASE_URL', 'THROTTLE_LIMIT', 'posthogHost', 'AUTH_MAX_FAILED_ATTEMPTS', 'KEYCLOAK_ENABLED', 'DEMO'])(
		'reads %s as a plain setting',
		(name) => {
			expect(isSecretName(name)).toBe(false);
		}
	);

	it('says nothing of a missing name', () => {
		expect(isSecretName(undefined)).toBe(false);
		expect(isSecretName(null)).toBe(false);
	});
});

describe('withoutCredentials', () => {
	it('keeps an address that holds no credentials as it is configured', () => {
		expect(withoutCredentials(' https://api.acme.example.com ')).toBe('https://api.acme.example.com');
	});

	it('drops the user name, the password, the query and the fragment', () => {
		expect(withoutCredentials('https://marie:s3cret-pass@api.acme.example.com:8443/v1?token=abc#key')).toBe(
			'https://api.acme.example.com:8443/v1'
		);
	});

	it('shows no part of a value that is not a web address', () => {
		expect(withoutCredentials('not an address')).toBeNull();
		expect(withoutCredentials(42)).toBeNull();
		expect(withoutCredentials('postgres://gauzy:planted-db-pass@db.acme.example.com/gauzy')).toBeNull();
		expect(withoutCredentials('user:pass host')).toBeNull();
	});
});

describe('presentValue', () => {
	it('shows a switch, whatever its name says', () => {
		expect(
			presentValue({ names: ['ADMIN_PASSWORD_RESET'], kind: InstallationValueKind.SWITCH, value: false })
		).toEqual({
			masked: false,
			isSet: true,
			value: false
		});
	});

	it('masks a switch that is not a boolean', () => {
		expect(presentValue({ names: ['DEMO'], kind: InstallationValueKind.SWITCH, value: 'yes' })).toEqual({
			masked: true,
			isSet: true,
			value: null
		});
	});

	it('says only whether a secret is set', () => {
		expect(presentValue({ names: ['POSTHOG_KEY'], kind: InstallationValueKind.SECRET, value: 'phc_live' })).toEqual(
			{
				masked: true,
				isSet: true,
				value: null
			}
		);
		expect(presentValue({ names: ['POSTHOG_KEY'], kind: InstallationValueKind.SECRET, value: '' })).toEqual({
			masked: true,
			isSet: false,
			value: null
		});
	});

	it('masks by name a value declared of a kind the allow-list shows', () => {
		expect(
			presentValue({
				names: ['DATABASE_CONNECTION_URL'],
				kind: InstallationValueKind.URL,
				value: 'https://db.acme.example.com'
			})
		).toEqual({ masked: true, isSet: true, value: null });
	});

	it('shows a number, a port, an address without its credentials and a known name', () => {
		expect(presentValue({ names: ['THROTTLE_LIMIT'], kind: InstallationValueKind.NUMBER, value: 60 }).value).toBe(
			60
		);
		expect(presentValue({ names: ['API_PORT'], kind: InstallationValueKind.PORT, value: '3000' }).value).toBe(3000);
		expect(
			presentValue({
				names: ['API_BASE_URL'],
				kind: InstallationValueKind.URL,
				value: 'https://ops:hunter2-long@api.acme.example.com'
			}).value
		).toBe('https://api.acme.example.com/');
		expect(
			presentValue({
				names: ['FILE_PROVIDER'],
				kind: InstallationValueKind.CHOICE,
				value: 'S3',
				choices: ['LOCAL', 'S3']
			}).value
		).toBe('S3');
	});

	it('masks a value that is not of its kind', () => {
		expect(presentValue({ names: ['API_PORT'], kind: InstallationValueKind.PORT, value: '99999' }).masked).toBe(
			true
		);
		expect(
			presentValue({ names: ['THROTTLE_TTL'], kind: InstallationValueKind.NUMBER, value: 'sixty' }).masked
		).toBe(true);
		expect(
			presentValue({ names: ['API_BASE_URL'], kind: InstallationValueKind.URL, value: 'user:pass host' }).masked
		).toBe(true);
		expect(
			presentValue({
				names: ['FILE_PROVIDER'],
				kind: InstallationValueKind.CHOICE,
				value: 'planted-provider',
				choices: ['LOCAL']
			}).masked
		).toBe(true);
	});

	it('masks a kind the allow-list does not name', () => {
		expect(presentValue({ names: ['APP_NAME'], kind: 'TEXT' as InstallationValueKind, value: 'Acme' })).toEqual({
			masked: true,
			isSet: true,
			value: null
		});
	});

	it('shows an unset plain value as none', () => {
		expect(presentValue({ names: ['API_BASE_URL'], kind: InstallationValueKind.URL, value: undefined })).toEqual({
			masked: false,
			isSet: false,
			value: null
		});
	});
});
