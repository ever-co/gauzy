/** The longest release the console's `release` columns hold. */
const RELEASE_LENGTH = 40;

/** The release this process runs, as the deployment states it, or none. */
export function releaseOf(env: NodeJS.ProcessEnv): string | null {
	const release = env['GAUZY_APP_VERSION']?.trim();
	if (!release) {
		return null;
	}
	return release.slice(0, RELEASE_LENGTH);
}
