import type { ApolloServerPlugin } from '@apollo/server';
import { GraphQLError, Kind, type FragmentDefinitionNode, type SelectionSetNode } from 'graphql';
import type { Context } from './context.js';

// Root fields a Claude (MCP) token may reach; every other field is refused before it runs.
// Until US-003 adds the real allowlist, Claude may only check who it is signed in as.
const MCP_ROOT_FIELDS = new Set(['__typename', 'me']);

// Validation has already run, so every fragment spread names a fragment and none is cyclic.
function rootFields(selectionSet: SelectionSetNode, fragments: Map<string, FragmentDefinitionNode>): string[] {
  return selectionSet.selections.flatMap(selection => {
    if (selection.kind === Kind.FIELD) return [selection.name.value];
    if (selection.kind === Kind.INLINE_FRAGMENT) return rootFields(selection.selectionSet, fragments);
    return rootFields(fragments.get(selection.name.value)!.selectionSet, fragments);
  });
}

export const mcpAllowlist: ApolloServerPlugin<Context> = {
  async requestDidStart() {
    return {
      async didResolveOperation({ contextValue, operation, document }) {
        if (!contextValue.mcp) return;
        const fragments = new Map(document.definitions
          .filter((definition): definition is FragmentDefinitionNode => definition.kind === Kind.FRAGMENT_DEFINITION)
          .map(fragment => [fragment.name.value, fragment]));
        const fields = operation ? rootFields(operation.selectionSet, fragments) : ['an unnamed operation'];
        const refused = fields.filter(name => !MCP_ROOT_FIELDS.has(name));
        if (refused.length) {
          throw new GraphQLError(`Not available to Claude: ${[...new Set(refused)].join(', ')}`, {
            extensions: { code: 'FORBIDDEN', http: { status: 403 } },
          });
        }
      },
    };
  },
};
