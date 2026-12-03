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
  // Each rebuilds a customer data request's whole file from stored orders.
  'Query.shopifyDataRequestDownload',
]);

type Fragments = Map<string, FragmentDefinitionNode>;
type Counts = Map<string, number>;

// Counts only need to tell once from more than once, so they stop at 2.
function addCounts(into: Counts, from: Counts) {
  for (const [coordinate, count] of from) into.set(coordinate, Math.min(2, (into.get(coordinate) ?? 0) + count));
}

/**
 * How often each Type.field is selected (1, or 2 for "more than once"), expanding every fragment spread
 * where it is used. Each fragment is counted once and its counts reused, so the work stays linear in the
 * document even when fragments spread each other many times over.
 */
function countFields(schema: GraphQLSchema, selectionSet: SelectionSetNode, parent: GraphQLNamedType | null | undefined,
  fragments: Fragments, memo: Map<string, Counts>, spreading: Set<string> = new Set()): Counts {
  const counts: Counts = new Map();
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD) {
      const coordinate = parent ? parent.name + '.' + selection.name.value : selection.name.value;
      counts.set(coordinate, Math.min(2, (counts.get(coordinate) ?? 0) + 1));
      const field = parent && (isObjectType(parent) || isInterfaceType(parent)) ? parent.getFields()[selection.name.value] : undefined;
      if (selection.selectionSet) addCounts(counts, countFields(schema, selection.selectionSet, field && getNamedType(field.type), fragments, memo, spreading));
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      const type = selection.typeCondition ? schema.getType(selection.typeCondition.name.value) : parent;
      addCounts(counts, countFields(schema, selection.selectionSet, type, fragments, memo, spreading));
    } else {
      const name = selection.name.value;
      const fragment = fragments.get(name);
      // A fragment that spreads itself is invalid; validation reports it.
      if (!fragment || spreading.has(name)) continue;
      let fragmentCounts = memo.get(name);
      if (!fragmentCounts) {
        spreading.add(name);
        fragmentCounts = countFields(schema, fragment.selectionSet, schema.getType(fragment.typeCondition.name.value), fragments, memo, spreading);
        spreading.delete(name);
        memo.set(name, fragmentCounts);
      }
      addCounts(counts, fragmentCounts);
    }
  }
  return counts;
}

/** Passed to ApolloServer as parseOptions: the parser stops at the token limit before building an AST. */
export const queryParseOptions = { maxTokens: MAX_QUERY_TOKENS };

/**
 * A lone UTF-16 surrogate is not text: it cannot be encoded as UTF-8 or JSON, and the query engine
 * rejects a value holding one with an internal error that quotes its own source. A request carrying
 * one is malformed, so it is refused before any resolver runs. Valid pairs (emoji and the like) pass.
 */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function hasLoneSurrogate(value: unknown, seen = new Set<unknown>()): boolean {
  if (typeof value === 'string') return LONE_SURROGATE.test(value);
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  return Object.values(value as Record<string, unknown>).some(each => hasLoneSurrogate(each, seen));
}

/** Names of the variables that carry a lone surrogate, at any depth, for the error message. */
export function variablesWithLoneSurrogates(variables: Record<string, unknown> | null | undefined): string[] {
  return Object.entries(variables ?? {}).filter(([, value]) => hasLoneSurrogate(value)).map(([name]) => name);
}

export const queryLimits: ApolloServerPlugin<Context> = {
  async requestDidStart() {
    return {
      async didResolveOperation({ operation, document, schema, request }) {
        if (!operation) return;
        const malformed = variablesWithLoneSurrogates(request.variables);
        if (malformed.length) {
          throw new GraphQLError(`${malformed.join(', ')} must contain valid text: a lone surrogate is not a character.`, {
            extensions: { code: 'BAD_USER_INPUT', http: { status: 400 } },
          });
        }
        const fragments = new Map(document.definitions
          .filter((definition): definition is FragmentDefinitionNode => definition.kind === Kind.FRAGMENT_DEFINITION)
          .map(fragment => [fragment.name.value, fragment]));
        const rootType = operation.operation === 'query' ? schema.getQueryType()
          : operation.operation === 'mutation' ? schema.getMutationType() : schema.getSubscriptionType();
        const counts = countFields(schema, operation.selectionSet, rootType, fragments, new Map());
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
