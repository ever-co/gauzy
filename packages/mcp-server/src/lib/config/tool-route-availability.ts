/**
 * Written by `node tools/scripts/mcp-tool-route-check.mjs --write`: the existing MCP tools whose routes the check
 * did not find, each with why. MCP clients are offered them as before; the agent tool catalogue withholds them only
 * where a tenant turned `ai.mcp.hideFailingTools` on.
 */
export const TOOL_ROUTE_FAILURES: Readonly<Record<string, readonly string[]>> = {};
