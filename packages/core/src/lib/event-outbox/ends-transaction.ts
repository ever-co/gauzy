/**
 * Whether an error ended the whole transaction a savepoint was opened in, and not the savepoint alone: a MySQL
 * deadlock, on which InnoDB rolls the transaction back. Its write is then gone, and a statement after it would run, and commit,
 * outside any transaction: a fact appended there would tell of a write that never happened. On PostgreSQL a failed
 * statement, a deadlock included, rolls back to the savepoint, and the write's transaction goes on.
 */
export function endsTransaction(error: unknown): boolean {
	const failure = error as { code?: unknown; errno?: unknown; driverError?: { code?: unknown; errno?: unknown } };
	const code = failure?.code ?? failure?.driverError?.code;
	const errno = failure?.errno ?? failure?.driverError?.errno;
	return code === 'ER_LOCK_DEADLOCK' || errno === 1213;
}
