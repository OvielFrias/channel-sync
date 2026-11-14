import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { buildSchema, Kind, parse, printSchema, validate } from 'graphql';
import { typeDefs } from '../src/schema.js';

const mcp = new URL('../../MCP/', import.meta.url);
const schema = buildSchema(typeDefs);

test('MCP/schema.graphql matches the backend schema', () => {
  assert.equal(readFileSync(new URL('schema.graphql', mcp), 'utf8'), printSchema(schema) + '\n',
    'MCP/schema.graphql is out of date: run `npm run mcp:schema` in backend/');
});

test('each MCP operation is one named, documented operation that validates against the schema', () => {
  const folder = new URL('operations/', mcp);
  const files = readdirSync(folder).filter(name => name.endsWith('.graphql'));
  assert.ok(files.length > 0);
  for (const file of files) {
    const document = parse(readFileSync(new URL(file, folder), 'utf8'));
    assert.equal(document.definitions.length, 1, file);
    const [operation] = document.definitions;
    assert.equal(operation.kind, Kind.OPERATION_DEFINITION, file);
    assert.equal(operation.name?.value, file.replace(/\.graphql$/, ''), file);
    // Apollo MCP uses the leading """ description as the tool description Claude reads.
    assert.ok(operation.description?.block && operation.description.value.trim(), `${file} needs a leading """ docstring`);
    assert.deepEqual(validate(schema, document).map(error => error.message), [], file);
  }
});

// The same checks as scripts/mcp-auth-gate.sh, which the workflows run before a build or a deploy.
test('MCP/config.yaml requires a token on /mcp, sends no static headers and sets mutation_mode explicitly', () => {
  const config = readFileSync(new URL('config.yaml', mcp), 'utf8').replace(/^[ \t]*#.*\n/gm, '');
  assert.doesNotMatch(config, /^\s*headers\s*:/m);
  assert.match(config, /^overrides:\n(?:[ \t]+.*\n)*?[ \t]+mutation_mode: explicit$/m);
  const auth = /^transport:\n(?:[ \t]+.*\n)*? {2}auth:\n((?: {4}.*(?:\n|$))+)/m.exec(config)?.[1];
  assert.ok(auth, 'transport.auth is missing: /mcp would answer without a token');
  for (const list of ['servers', 'audiences', 'scopes']) {
    assert.match(auth, new RegExp(`^ {4}${list}:\\n {6}- \\S`, 'm'), `transport.auth.${list} needs at least one entry`);
  }
});
