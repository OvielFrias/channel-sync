import type { ApolloServerPlugin } from '@apollo/server';
import {
  getArgumentValues, getVariableValues, GraphQLError, Kind, type FieldNode, type FragmentDefinitionNode, type OperationTypeNode, type SelectionSetNode,
} from 'graphql';
import type { Context } from './context.js';
import { MAX_TAG_ITEMS } from './email-resolvers.js';
import { usesInventoryScan } from './services/shopify-inventory-view.js';

// Root fields a Claude (MCP) token may reach, by operation type. Every other field is refused before
// it runs, so a field added to the schema later stays closed to Claude until it is listed here.
// __schema and __type stay off the list: Apollo's introspect and search tools read MCP/schema.graphql.
export const MCP_ROOT_FIELDS: Record<OperationTypeNode, ReadonlySet<string>> = {
  query: new Set([
    '__typename', 'me', 'organizations',
    // What the tools in MCP/operations select.
    'clients', 'clientsOverview', 'clientOverview',
    'clientEmailInsights', 'emailActivities', 'emailActivityText', 'emailActivityContent', 'emailTagOptions', 'clientShopifyProducts',
    'stockAlertRules', 'stockAlerts', 'shopifyInventory',
  ]),
  // The only write: MCP/operations/TagEmails.graphql. Apollo's execute tool refuses mutations written by hand.
  mutation: new Set(['tagEmailActivities']),
  subscription: new Set(),
};

// Stats that Meta and Shopify serve first-hand, so the refusal sends Claude to their connectors.
const PLATFORM_STATS = /^(metrics$|meta|shopifyOrders$|shopifyDailyStats$)/;

// Limits for Claude tokens only. The tools in MCP/operations go 4 levels deep.
const MAX_DEPTH = 6;
// Aliases count: every shopifyInventory selection is a live call to Shopify.
const MAX_ROOT_SELECTIONS = 10;
const MAX_RESPONSE_BYTES = 1024 * 1024;

type Fragments = Map<string, FragmentDefinitionNode>;

const refusal = (message: string, code: string, status: number) =>
  new GraphQLError(message, { extensions: { code, http: { status } } });

function markBadInput(error: GraphQLError) {
  error.extensions.code = 'BAD_USER_INPUT';
  if (!error.path) error.extensions.http = { status: 400 };
}

// Validation has already run, so every fragment spread names a fragment and none is cyclic.
// Like the executor, this reads each fragment once: spreading it again adds no fields.
export function rootFields(selectionSet: SelectionSetNode, fragments: Fragments, spread = new Set<string>()): FieldNode[] {
  return selectionSet.selections.flatMap(selection => {
    if (selection.kind === Kind.FIELD) return [selection];
    if (selection.kind === Kind.INLINE_FRAGMENT) return rootFields(selection.selectionSet, fragments, spread);
    if (spread.has(selection.name.value)) return [];
    spread.add(selection.name.value);
    return rootFields(fragments.get(selection.name.value)!.selectionSet, fragments, spread);
  });
}

// How many fields deep the selection goes. A fragment's depth is worked out once, however often it is spread.
export function selectionDepth(selectionSet: SelectionSetNode | undefined, fragments: Fragments, known = new Map<string, number>()): number {
  if (!selectionSet) return 0;
  return selectionSet.selections.reduce((deepest, selection) => {
    if (selection.kind === Kind.FIELD) return Math.max(deepest, 1 + selectionDepth(selection.selectionSet, fragments, known));
    if (selection.kind === Kind.INLINE_FRAGMENT) return Math.max(deepest, selectionDepth(selection.selectionSet, fragments, known));
    const name = selection.name.value;
    if (!known.has(name)) known.set(name, selectionDepth(fragments.get(name)!.selectionSet, fragments, known));
    return Math.max(deepest, known.get(name)!);
  }, 0);
}

export const mcpAllowlist: ApolloServerPlugin<Context> = {
  async requestDidStart({ contextValue }) {
    if (!contextValue.mcp) return;
    return {
      async didResolveOperation({ operation, document, schema, request }) {
        if (!operation) throw refusal('Not available to Claude: a document without one operation to run.', 'FORBIDDEN', 403);
        const fragments: Fragments = new Map(document.definitions
          .filter((definition): definition is FragmentDefinitionNode => definition.kind === Kind.FRAGMENT_DEFINITION)
          .map(fragment => [fragment.name.value, fragment]));
        const fields = rootFields(operation.selectionSet, fragments);
        const refused = [...new Set(fields.map(field => field.name.value).filter(name => !MCP_ROOT_FIELDS[operation.operation].has(name)))];
        if (refused.length) {
          const hint = refused.some(name => PLATFORM_STATS.test(name)) ? ' For Meta and Shopify stats, ask the Meta or Shopify connector.' : '';
          throw refusal(`Not available to Claude: ${refused.join(', ')}.${hint}`, 'FORBIDDEN', 403);
        }
        if (fields.length > MAX_ROOT_SELECTIONS) {
          throw refusal(`Claude can ask for at most ${MAX_ROOT_SELECTIONS} root fields in one request, aliases included.`, 'BAD_USER_INPUT', 400);
        }
        // Arguments are read as the executor reads them: variables, defaults, and one item given for a list.
        const tag = schema.getMutationType()?.getFields().tagEmailActivities;
        const tagging = operation.operation === 'mutation' && tag ? fields.filter(field => field.name.value === tag.name) : [];
        const inventory = schema.getQueryType()?.getFields().shopifyInventory;
        const inventorySelections = operation.operation === 'query' && inventory
          ? fields.filter(field => field.name.value === inventory.name) : [];
        const { coerced } = tagging.length || inventorySelections.length > 1
          ? getVariableValues(schema, operation.variableDefinitions ?? [], request.variables ?? {}, { maxErrors: 50 }) : {};
        let items = 0;
        let scans = 0;
        try {
          // Apollo reports variable coercion errors during execution. Here, argument coercion
          // can still fail, e.g. null passed for a variable with a default used as a required argument.
          if (coerced) {
            for (const field of tagging) items += (getArgumentValues(tag!, field, coerced).items as unknown[]).length;
            for (const field of inventorySelections) scans += Number(usesInventoryScan(getArgumentValues(inventory!, field, coerced)));
          }
        } catch (error) {
          if (error instanceof GraphQLError) markBadInput(error);
          throw error;
        }
        if (items > MAX_TAG_ITEMS) {
          throw refusal(`Claude can tag at most ${MAX_TAG_ITEMS} emails in one request, aliases included.`, 'BAD_USER_INPUT', 400);
        }
        if (scans > 1) {
          throw refusal('Claude can request at most one full-store Shopify inventory scan per operation, aliases included.', 'BAD_USER_INPUT', 400);
        }
        if (selectionDepth(operation.selectionSet, fragments) > MAX_DEPTH) {
          throw refusal(`Claude can ask for fields at most ${MAX_DEPTH} levels deep.`, 'BAD_USER_INPUT', 400);
        }
      },
      async didEncounterErrors({ errors }) {
        // Apollo assigns BAD_USER_INPUT to variable definition errors itself. Arguments and
        // directives that reject a variable at its point of use refer to the variable node instead.
        for (const error of errors) {
          if (!error.extensions.code && error.nodes?.length === 1 && error.nodes[0].kind === Kind.VARIABLE) markBadInput(error);
        }
      },
      async willSendResponse({ response }) {
        const { body } = response;
        if (body.kind !== 'single' || Buffer.byteLength(JSON.stringify(body.singleResult)) <= MAX_RESPONSE_BYTES) return;
        body.singleResult = { errors: [{
          message: 'The answer is over 1 MB, too large for Claude. Ask for fewer rows or fewer fields.',
          extensions: { code: 'RESPONSE_TOO_LARGE' },
        }] };
      },
    };
  },
};
