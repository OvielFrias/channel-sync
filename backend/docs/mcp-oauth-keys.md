# MCP sign-in for Claude: keys, settings and rotation

The backend is the OAuth 2.1 authorization server for the Apollo MCP server. Claude (Claude.ai,
Claude Desktop or Claude Code) registers itself, sends the user to the app's consent page, and gets
an access token signed with an RSA key (RS256, 2048 bits). Apollo MCP checks that token against the
public keys at `/oauth/jwks` and forwards it to GraphQL, where `context.ts` checks it again and
marks the request as MCP. This key is separate from `JWT_SECRET`, which signs the app's own logins.

    GET  /.well-known/oauth-authorization-server   RFC 8414 metadata
    POST /oauth/register                           RFC 7591, public clients, Claude callback or loopback redirects only
    GET  /oauth/authorize                          code + PKCE S256, state, resource = MCP_PUBLIC_URL -> /consent?request=<id>
    GET  /oauth/complete                           after Allow: issues the code to the browser that started the request
    POST /oauth/token                              authorization_code and refresh_token grants
    POST /oauth/revoke                             RFC 7009, refresh or access token
    GET  /oauth/jwks                               current key, plus the previous one during a rotation

## Settings

| Variable | What it is |
|---|---|
| `MCP_OAUTH_SIGNING_KEY` | The private key, base64 of PKCS8 DER (PKCS1 DER, which `openssl genpkey -outform DER` writes on OpenSSL 3.0, is also accepted). Unset in production turns MCP sign-in off: the endpoints answer 404 and the backend logs one line. Unset in development, the backend makes a key in memory, so Claude has to sign in again after each restart. A malformed key stops `production-init`. |
| `MCP_OAUTH_PREVIOUS_PUBLIC_KEY` | Optional. The retiring key's public half, base64 of SPKI DER. Published in the JWKS and accepted on verify, so a rotation logs no one out. |
| `MCP_ISSUER_URL` | The issuer, an HTTPS origin with no path or trailing slash. Apollo's `transport.auth.servers` and `issuers` must be the same string, byte for byte. `compose.prod.yml` gives the backend and Apollo the same value, `https://${CHANNELSYNC_DOMAIN}` unless the Compose `.env` sets `MCP_ISSUER_URL`. Outside Compose it defaults to `API_PUBLIC_URL`. |
| `MCP_PUBLIC_URL` | The MCP server's URL: the tokens' audience and the only accepted `resource`. Apollo's `audiences` and `resource` use the same value. `compose.prod.yml` sets `https://${CHANNELSYNC_DOMAIN}/mcp` for both unless the Compose `.env` overrides it. Outside Compose it defaults to the issuer plus `/mcp`. |
| `MCP_OAUTH_REGISTER_PER_MINUTE`, `MCP_OAUTH_TOKEN_PER_MINUTE` | Optional. The per-address limits on `/oauth/register` and `/oauth/token`, default 10 and 60. See Rate limits. |

Apollo starts only when both are set, and it fetches `${MCP_ISSUER_URL}/.well-known/oauth-authorization-server`
and the JWKS over that URL. The MCP container must be able to reach the server's own public domain.
With the bundled Caddy, `compose.prod.yml` gives Caddy a network alias of `CHANNELSYNC_DOMAIN`, so
that name resolves to Caddy inside the Compose network.
Caddy routes `/oauth/*` and `/.well-known/oauth-authorization-server` on `CHANNELSYNC_DOMAIN` to the
backend in all three modes. With your own proxy, MCP sign-in is not supported as shipped (see
`SELF_HOSTING.md`).

Keep the key in the server's env file (`.env.production`, mode 600) and nowhere else. `*.pem` and
`*.der` are in `.gitignore` in case a key file is made inside the repo, but the steps below delete
the file straight away.

## Make the first key

The deploy does this. When `.env.production` has no `MCP_OAUTH_SIGNING_KEY` line,
`scripts/deploy-api.sh` generates the key before it recreates the app containers and deletes
the temporary key files even if generation fails. It writes the updated file with mode 600
and renames it over the old one. The deploy prints `Created the MCP sign-in key in .env.production`
without the value and recreates a backend that lacks the key in the file. If startup fails after
the deploy added a key, it removes the new key, tries to start the backend without it, and reports
failure. It keeps existing key lines. If `openssl` is missing or fails, or the key line is empty,
it warns and continues with sign-in off. `RUN.md` has the details, including the second deploy
the first release needs.

To do it by hand instead, on the server, next to `.env.production`. The leading `\n` keeps the new
line separate if the file does not end with a newline; a blank line is harmless.

```sh
umask 077
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out mcp-oauth-key.pem
openssl pkcs8 -topk8 -nocrypt -in mcp-oauth-key.pem -outform DER -out mcp-oauth-key.der
rm mcp-oauth-key.pem
printf '\nMCP_OAUTH_SIGNING_KEY=%s\n' "$(base64 < mcp-oauth-key.der | tr -d '\n')" >> .env.production
rm mcp-oauth-key.der
chmod 600 .env.production
```

Restart the backend and the MCP service. Never print the key to the terminal or paste it in chat.

## Rotate the key

1. Publish the current key's public half as the previous key:

   ```sh
   current=$(grep '^MCP_OAUTH_SIGNING_KEY=' .env.production | cut -d= -f2-)
   printf '\nMCP_OAUTH_PREVIOUS_PUBLIC_KEY=%s\n' \
     "$(printf '%s' "$current" | base64 -d | openssl pkey -inform DER -pubout -outform DER | base64 | tr -d '\n')" >> .env.production
   unset current
   ```

2. Make a new key as above and replace the old `MCP_OAUTH_SIGNING_KEY` line with it.
3. Restart the backend and the MCP service. The JWKS now lists both keys. Access tokens signed with
   the old key keep working until they expire, at most 15 minutes later. Refresh tokens are opaque
   and are not affected by the key.
4. After at least an hour, remove `MCP_OAUTH_PREVIOUS_PUBLIC_KEY` and restart again.

If the key may have leaked, skip step 1 so old tokens stop working at once. Claude refreshes and
carries on. To make everyone connect again as well, delete every row in `OAuthGrant`.

## Consent is bound to the browser that started it

Registration is open, so anyone can register a client with the Claude callback, call
`/oauth/authorize` and send someone the `/consent?request=<id>` link. Approving that link must not
hand the sender a code for their own PKCE verifier. So:

1. `/oauth/authorize` sets a cookie on the API's domain holding a random 256-bit nonce, and stores
   only its SHA-256 on the request (`OAuthCode.browserHash`). In production the cookie is
   `__Host-mcp_consent_<request id>` with `HttpOnly; SameSite=Lax; Secure; Path=/`. `__Host-` stops
   a sibling subdomain from planting one, and it requires `Path=/`. Without HTTPS (development) it is
   `mcp_consent_<request id>` with `Path=/oauth`. It lasts 10 minutes, as long as the request.
2. Allow on the consent page (`approveOAuthAuthorization`) records the user and the SHA-256 of a
   new one-time secret (`OAuthCode.approvalHash`), and returns
   `<issuer>/oauth/complete?request=<id>&approval=<secret>`. It returns no code. The page navigates
   the browser there.
3. `/oauth/complete` issues the 60-second code and redirects to the client's callback with `code`,
   `state` and `iss` only if the request is approved, unexpired and not yet completed, the cookie's
   hash matches and the secret's hash matches. It then clears the cookie. Anything else issues
   nothing and shows a plain error page (403, `no-store`, `frame-ancestors 'none'`, `no-referrer`)
   that tells the user not to send its address to anyone and to start again from Claude. If the
   secret's hash matches an approved, unexpired, uncompleted request but the cookie is missing or
   does not match, the request row is deleted as well, so the browser that has the cookie cannot
   finish it with that URL later. Only someone holding the 256-bit secret can cause this.

The person who opened a forwarded link has the secret but not the cookie. The person who sent it
has the cookie but not the secret. Neither can complete it.

A forwarded `/oauth/authorize` URL is a different case, and the cookie does not stop it: the
victim's own browser starts the request and gets the cookie, so it can complete it. The defences
there are the warning on the consent page and Claude's own `state` check on its callback. No
authorization server can close this, because it cannot tell who sent the victim the URL.

Deny still sends `error=access_denied` straight back to the client. The consent page is on the
app's domain, so in split and api mode it cannot read the API's cookie, and there is no credentialed
CORS: the check happens on a top-level navigation to the API, where `SameSite=Lax` cookies are
sent. Caddy already routes `/oauth/*` to the backend in all three modes.

## Lifetimes and revocation

| Thing | Lifetime |
|---|---|
| Consent request (`/consent?request=`) and its cookie | 10 minutes. An approval must be completed within the same 10 minutes. |
| Completion URL (`/oauth/complete`) | One use, and only in the browser that started the request |
| Authorization code | 60 seconds, one use. A second use revokes what the first one issued. |
| Access token | 15 minutes |
| Refresh token | Rotates on every use and lasts 14 days unused. Using an old one again revokes the connection. |
| Connection (grant) | 30 days from approval, then Claude asks the user to sign in again |
| Registered client that never connected | A day. After that, authorize answers `invalid_client` and the user removes and re-adds the connector in Claude. A client that connected once is kept, so Claude can sign in again after a revoke. |

Expired consent requests nobody approved are deleted at once. Registration and authorize are open
to anyone, so these two rules keep what they write from piling up.

A connection ends when the user revokes it in Settings > Connected apps, when Claude calls
`/oauth/revoke`, when an owner or admin removes the user from an organization, or when the user is
deleted. Access tokens are checked against a live connection on every request, so each of these
takes effect at once. Removal also deletes the user's approved codes that Claude has not exchanged
yet, so none of them becomes a new connection. The app has no password change yet. When one is
added, it must call `revokeUserGrants` from `src/oauth-server.ts` as well.

A code is bound to the resource it was approved for. If `MCP_PUBLIC_URL` changes between approval
and exchange, the exchange fails and Claude starts the sign-in again.

## What a Claude token can reach

`src/mcp-allowlist.ts` lists the root fields a Claude token may select, by operation type. The query
list is the fields the tools in `MCP/operations` select, plus `__typename`, `me` and `organizations`.
The mutation list holds one field, `tagEmailActivities`. Every other root field answers `FORBIDDEN` (HTTP 403) before any resolver
runs, and the message names the field. A field added to the schema later is refused until it is added
to the list. `__schema` and `__type` are refused too: Apollo's introspect and search tools read
`MCP/schema.graphql`, not the backend.

For Claude tokens only, a request may select at most 10 root fields (aliases count) and go at most 6
levels deep; more answers `BAD_USER_INPUT` (HTTP 400). An answer over 1 MB is replaced with a
`RESPONSE_TOO_LARGE` error. App logins are not affected by the list or the limits.

### The one mutation: `tagEmailActivities`

It is the only write a Claude token can make, and the only mutation in `MCP/operations`
(`TagEmails.graphql`). Apollo's execute tool refuses a mutation written by hand. It takes `items` and a
`mode`, and returns one result per email: `SAVED`, `REJECTED` with a reason, or `SKIPPED`.

- **Item cap.** 1 to 50 emails per call, each `activityId` at most once. A call outside that range answers
  `BAD_USER_INPUT`. One rejected email does not stop the others.
- **Mode `SUGGEST`.** Open to anyone who can see the client (the same access as reading it). It stores
  `suggestedFormat`, `suggestedIntent` and `suggestedProductIds` with `suggestedBy` set to `claude`, and
  does not change the approved tags. A person approves it in the app's tag editor. Only a Claude token
  may use `SUGGEST`; the app refuses it.
- **Mode `APPROVE`.** Owners and admins of the client's organization only. It saves the tags as approved
  and sets `reviewedAt`. For anyone else the emails come back `REJECTED`, as if they did not exist.
- **Approved emails are never overwritten.** An email a person has already approved is `SKIPPED`. Only the
  app's tag editor replaces approved tags.
- **Fixed lists.** `format` is `plain-text` or `designed`. `intent` is `offer`, `launch`, `educational`,
  `story` or `social-proof`. Any other value is `REJECTED`. Either may be left empty.
- **Products.** At most 50 `productIds` per email, each a Shopify product GID
  (`gid://shopify/Product/<number>`). Ids not already on the email are checked against the client's
  connected, enabled Shopify stores. An unknown id is `REJECTED`; if Shopify cannot be reached, the email
  is `REJECTED` and the edit can be retried.
- **Audit columns.** Every write sets `taggedByUserId` to the signed-in user and `taggedVia` to `claude`
  (`app` for the app's editor) on the email activity. The backend also logs one line per Claude call with
  the user id, the mode, and the counts saved, rejected and skipped.

Org and role access still applies to every allowed field, through `actor()`, exactly as for an app login.

## Rate limits

Limits are kept in memory, per caller IPv4 address or IPv6 /64, per minute: register 10,
authorize 30, complete 30, deny 30, token 60, revoke 30. Sign-in through `login` allows 30 attempts
per address or prefix and 10 per email address every 15 minutes. A correct password clears that email
address's count, so only failures pile up.

The database holds up to 10,000 registered clients and 10,000 authorization requests and codes.
Registration and authorization each prune expired rows before admitting a new one and return 503
if their table is still full. An unused registration with no outstanding request expires after
a day. Client ids that have connected are kept for reconnects and count toward the registration
ceiling. Issued codes count toward the authorization ceiling while retained for replay detection.

The API uses up to five consent cookies per browser. On a new authorization it clears or reuses
stale slots and replaces the oldest outstanding cookie if all five slots are occupied. Completion and
denial clear that request's cookie on the API origin. Connected apps records the host and port of
the approved callback. Connections created before this change show an unknown host.

- **Which address.** The backend uses the last `X-Forwarded-For` entry. That is the caller only if the
  proxy directly in front of the backend sets it from the address it saw. Caddy does this for
  `/graphql` and the OAuth paths in single, api and split mode. On the split-mode app domain and
  with your own proxy, requests go through the frontend's nginx, which takes the caller from its
  proxy's `X-Forwarded-For` (`set_real_ip_from` the private ranges, `real_ip_header`) and forwards
  only that one address. `tests/self-host-config.sh` checks both paths with Docker. Any other chain
  of proxies must do the same, or every user shares one address and one limit.
- **No count per `client_id`.** A `client_id` appears in every authorize URL, so a count keyed on
  it would let anyone hold another client at 429 and stop it refreshing. Tokens are 256-bit and
  need no guess limit; the per-address limits cover floods.
- **Claude.ai's servers share addresses.** Claude.ai calls `/oauth/register` and `/oauth/token`
  from Anthropic's egress addresses, so every Claude.ai user of one deployment shares those two
  limits. At one refresh per user every 15 minutes, 60 a minute covers several hundred active
  users. If users see sign-in or refresh errors, raise `MCP_OAUTH_REGISTER_PER_MINUTE` or
  `MCP_OAUTH_TOKEN_PER_MINUTE` in `.env.production` and restart the backend. `/oauth/authorize`
  comes from each user's own browser.
- **The per-email limit is kept on purpose.** Someone who knows a user's email address can make
  that user wait up to 15 minutes to sign in to the app. Signed-in sessions are not affected,
  because refresh is not throttled. The 8 character minimum password needs a guess limit per
  account, so this is the accepted trade-off (tech lead decision, US-002 review).
- **Memory is bounded.** The counts per address and the sign-in counts per email address are kept
  in two maps of at most 50,000 keys each. Expired windows are swept once a minute; if a map is
  still full, it starts over, which loosens its limits for a moment rather than letting a flood
  of distinct keys use up memory. A flood of address keys never clears the email counts.
  Clearing those takes 50,000 failed sign-ins with
  distinct email addresses, and a blocked address adds no email keys.

The backend never logs tokens, codes, PKCE verifiers, consent cookies, approval secrets or the
`Authorization` header. A failed
OAuth request logs only the error message. `tests/oauth.test.ts` captures everything the server
prints during a full sign-in and checks that none of those values appears in it. The `mcp`
workflow runs a real sign-in through Apollo MCP and fails if the backend's or Apollo's log holds
a JWT, a bearer token or an `Authorization` header.
