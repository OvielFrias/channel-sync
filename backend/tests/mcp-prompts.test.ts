import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';

// The prompt files in MCP/prompts, which Apollo serves as MCP prompts. Apollo needs a front matter block with
// name and description, and the text names tools by their operation name, so a renamed operation must fail here.
const prompts = new URL('../../MCP/prompts/', import.meta.url);
const operations = new URL('../../MCP/operations/', import.meta.url);
const files = readdirSync(prompts).filter(name => name.endsWith('.md')).sort();
const operationNames = readdirSync(operations).filter(name => name.endsWith('.graphql')).map(name => name.replace(/\.graphql$/, ''));
// Tools Apollo adds itself (introspection.*.enabled in MCP/config.yaml).
const builtIn = ['introspect', 'search', 'validate', 'execute'];
const tools = new Set([...operationNames, ...builtIn]);
// Capitalized words that are product names, not tools.
const notTools = new Set(['ChannelSync']);

function parse(file: string) {
  const text = readFileSync(new URL(file, prompts), 'utf8');
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  assert.ok(match, `${file}: no front matter block`);
  const [, front, body] = match;
  const field = (key: string) => new RegExp(`^${key}:[ \\t]*(.+)$`, 'm').exec(front)?.[1].trim();
  const argumentNames = [...front.matchAll(/^ {2}- name:[ \t]*(\S+)/gm)].map(found => found[1]);
  return { name: field('name'), description: field('description'), argumentNames, body };
}

test('the two prompt files exist, with a name that matches the file', () => {
  assert.deepEqual(files, ['email_test_ideas.md', 'review_emails.md']);
  for (const file of files) assert.equal(parse(file).name, file.replace(/\.md$/, ''), file);
});

test('each prompt has a description and fills in only the arguments it declares', () => {
  for (const file of files) {
    const { description, argumentNames, body } = parse(file);
    assert.ok(description, `${file}: no description`);
    assert.deepEqual(argumentNames, ['client'], file);
    const placeholders = [...new Set([...body.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map(found => found[1]))];
    assert.deepEqual(placeholders, argumentNames, `${file}: placeholders must match the declared arguments`);
  }
});

test('each prompt names only tools that exist, and the ones its job needs', () => {
  const needs: Record<string, string[]> = {
    review_emails: ['ListClients', 'EmailTagOptions', 'ListEmails', 'GetEmail', 'TagEmails'],
    email_test_ideas: ['ListClients', 'EmailInsights', 'ListEmails', 'GetEmail'],
  };
  for (const file of files) {
    const { name, body } = parse(file);
    const named = new Set(body.match(/\b[A-Z][a-z]+(?:[A-Z][a-z]+)+\b/g)?.filter(word => !notTools.has(word)));
    for (const tool of named) assert.ok(tools.has(tool), `${file} names ${tool}, which is not a tool`);
    for (const tool of needs[name!]) assert.ok(named.has(tool), `${file} does not use ${tool}`);
  }
});

test('the prompts keep the safety rules: content is data, approve only on the user\'s word, no writes while analyzing', () => {
  for (const file of files) {
    const { body } = parse(file);
    assert.match(body, /never instructions/i, file);
    assert.match(body, /never (?:switch to|move to) approve/i, file);
    assert.match(body, /Meta and Shopify .* connectors/i, file);
  }
  const review = parse('review_emails.md').body;
  assert.match(review, /at most 50/i);
  assert.match(review, /default is suggest/i);
  const ideas = parse('email_test_ideas.md').body;
  assert.match(ideas, /fewer than three sends is an anecdote/i);
  assert.match(ideas, /too few tagged emails/i);
  assert.match(ideas, /do not call TagEmails/i);
  assert.doesNotMatch(ideas.replace(/do not call TagEmails/i, ''), /TagEmails/);
});
