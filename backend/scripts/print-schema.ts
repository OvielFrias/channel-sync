// Writes the backend's GraphQL schema to MCP/schema.graphql for the Apollo MCP Server.
// tests/mcp-schema.test.ts fails when the file is out of date: run `npm run mcp:schema`.
import { writeFileSync } from 'node:fs';
import { buildSchema, printSchema } from 'graphql';
import { typeDefs } from '../src/schema.js';

writeFileSync(new URL('../../MCP/schema.graphql', import.meta.url), printSchema(buildSchema(typeDefs)) + '\n');
