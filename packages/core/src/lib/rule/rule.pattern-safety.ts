// The analysis lives in `@gauzy/utils`, so that a browser screens a `MATCHES` pattern exactly as the server does;
// it is re-exported here so that existing imports keep working.
export {
	PatternRejection,
	RULE_MAX_MATCH_INPUT,
	RULE_MAX_PATTERN_ALTERNATIVES,
	RULE_MAX_PATTERN_AMBIGUITY,
	RULE_MAX_PATTERN_DEPTH,
	RULE_MAX_PATTERN_GROUPS,
	RULE_MAX_PATTERN_LOOPS,
	RULE_MAX_PATTERN_NODES,
	RULE_MAX_PATTERN_PATHS,
	RULE_MAX_PATTERN_REPETITION,
	analyzePattern
} from '@gauzy/utils';
export type { IPatternAnalysisOptions, IPatternVerdict } from '@gauzy/utils';
