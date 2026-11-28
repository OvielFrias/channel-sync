import type { ApolloServerPlugin } from '@apollo/server';
import {
  GraphQLError, Kind, getNamedType, isInterfaceType, isObjectType,
  type FragmentDefinitionNode, type GraphQLNamedType, type GraphQLSchema, type SelectionSetNode,
} from 'graphql';
import type { Context } from './context.js';
import { selectionDepth } from './mcp-allowlist.js';

// Limits for every caller, signed in or not. The app's largest document is about 160 tokens and
// 7 fields deep, so these leave room for growth while refusing documents built to exhaust the
// parser or validator. Claude tokens get tighter limits in mcp-allowlist.ts.
export const MAX_QUERY_TOKENS = 5_000;
export const MAX_QUERY_DEPTH = 12;
// Fields whose answer can be megabytes (saved dataset and job JSON, stored email content). Each may be
// selected once per operation, at any depth, counting every alias and every use of a fragment, so one
// request cannot repeat it into server memory. The lists that hold them are single-use too.
export const SINGLE_USE_FIELDS = new Set([
  'Query.datasets', 'Dataset.dataJson',
  'Query.jobs', 'AnalysisJob.inputJson', 'AnalysisJob.outputJson',
  'Query.emailActivityContent', 'Query.emailActivityText',
]);

type Fragments = Map<string, FragmentDefinitionNode>;

/** How often each Type.field is selected, expanding every fragment spread where it is used. */
function countFields(schema: GraphQLSchema, selectionSet: SelectionSetNode, parent: GraphQLNamedType | null | undefined,
  fragments: Fragments, counts: Map<string, number>, spreading: ReadonlySet<string> = new Set()) {
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD) {
      const coordinate = parent ? parent.name + '.' + selection.name.value : selection.name.value;
      counts.set(coordinate, (counts.get(coordinate) ?? 0) + 1);
      const field = parent && (isObjectType(parent) || isInterfaceType(parent)) ? parent.getFields()[selection.name.value] : undefined;
      if (selection.selectionSet) countFields(schema, selection.selectionSet, field && getNamedType(field.type), fragments, counts, spreading);
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      const type = selection.typeCondition ? schema.getType(selection.typeCondition.name.value) : parent;
      countFields(schema, selection.selectionSet, type, fragments, counts, spreading);
    } else {
      const name = selection.name.value;
      const fragment = fragments.get(name);
      // A fragment that spreads itself is invalid; validation reports it.
      if (!fragment || spreading.has(name)) continue;
      countFields(schema, fragment.selectionSet, schema.getType(fragment.typeCondition.name.value), fragments, counts, new Set([...spreading, name]));
    }
  }
}

/** Passed to ApolloServer as parseOptions: the parser stops at the token limit before building an AST. */
export const queryParseOptions = { maxTokens: MAX_QUERY_TOKENS };

export const queryLimits: ApolloServerPlugin<Context> = {
  async requestDidStart() {
    return {
      async didResolveOperation({ operation, document, schema }) {
        if (!operation) return;
        const fragments = new Map(document.definitions
          .filter((definition): definition is FragmentDefinitionNode => definition.kind === Kind.FRAGMENT_DEFINITION)
          .map(fragment => [fragment.name.value, fragment]));
        const counts = new Map<string, number>();
        const rootType = operation.operation === 'query' ? schema.getQueryType()
          : operation.operation === 'mutation' ? schema.getMutationType() : schema.getSubscriptionType();
        countFields(schema, operation.selectionSet, rootType, fragments, counts);
        const repeated = [...counts].filter(([coordinate, count]) => count > 1 && SINGLE_USE_FIELDS.has(coordinate)).map(([coordinate]) => coordinate);
        if (repeated.length) {
          throw new GraphQLError(`${repeated.join(', ')} can be selected once per request.`, {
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
