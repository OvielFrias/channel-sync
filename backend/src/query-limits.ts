import type { ApolloServerPlugin } from '@apollo/server';
import { GraphQLError, Kind, type FragmentDefinitionNode } from 'graphql';
import type { Context } from './context.js';
import { rootFields, selectionDepth } from './mcp-allowlist.js';

// Limits for every caller, signed in or not. The app's largest document is about 160 tokens and
// 7 fields deep, so these leave room for growth while refusing documents built to exhaust the
// parser or validator. Claude tokens get tighter limits in mcp-allowlist.ts.
export const MAX_QUERY_TOKENS = 5_000;
export const MAX_QUERY_DEPTH = 12;
// Root fields whose answer can be megabytes (every saved dataset's JSON); each may be selected once per
// operation, aliases and fragments included, so one request cannot multiply it into server memory.
export const SINGLE_USE_ROOT_FIELDS = new Set(['datasets']);

/** Passed to ApolloServer as parseOptions: the parser stops at the token limit before building an AST. */
export const queryParseOptions = { maxTokens: MAX_QUERY_TOKENS };

export const queryLimits: ApolloServerPlugin<Context> = {
  async requestDidStart() {
    return {
      async didResolveOperation({ operation, document }) {
        if (!operation) return;
        const fragments = new Map(document.definitions
          .filter((definition): definition is FragmentDefinitionNode => definition.kind === Kind.FRAGMENT_DEFINITION)
          .map(fragment => [fragment.name.value, fragment]));
        const heavy = rootFields(operation.selectionSet, fragments).filter(field => SINGLE_USE_ROOT_FIELDS.has(field.name.value));
        const names = heavy.map(field => field.name.value);
        if (names.some((name, index) => names.indexOf(name) !== index)) {
          throw new GraphQLError(`${[...new Set(names)].join(', ')} can be selected once per request.`, {
            extensions: { code: 'BAD_USER_INPUT', http: { status: 400 } },
          });
        }
        if (selectionDepth(operation.selectionSet, fragments) > MAX_QUERY_DEPTH) {
          throw new GraphQLError(`Queries can select fields at most ${MAX_QUERY_DEPTH} levels deep.`, {
            extensions: { code: 'BAD_USER_INPUT', http: { status: 400 } },
          });
        }
      },
    };
  },
};
