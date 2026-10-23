# Email connectors: Klaviyo and Omnisend

Each client's Klaviyo or Omnisend account is connected with that account's own
private API key. There is no agency-wide email connection, so one client's key
can only ever read that client's account.

This first step only connects accounts. Nothing is synced yet; email metrics
will be added once we know which questions they need to answer.

## Connecting an account

An OWNER or ADMIN of the client's organization opens Settings -> Connections ->
Connect platform, picks the client and Klaviyo or Omnisend, and pastes the key.

- Klaviyo: Settings -> API keys -> Create private API key, with Custom
  access: Read for Accounts, Campaigns, Flows, Lists, Metrics and Segments.
  Private keys start with `pk_`. A six-character public site ID is refused.
- Omnisend: Store settings -> API keys -> Create API key, with read access to
  brand details, campaigns, automations, segments and analytics.

Leave customer records off (Klaviyo Profiles, Omnisend Contacts). A plain
read-only key can also read every subscriber's email and phone number, and the
reports we plan to sync do not need them. Neither provider lets us read a
key's permissions back, so the dialog asks for these scopes and the server
cannot enforce them.

These scopes cover what was checked against live accounts on 2026-10-23:
Klaviyo campaign and flow values reports and the Placed Order metric
aggregates, and Omnisend `POST /api/analytics/reports` (limited to 55
requests per brand per day).

## What happens to the key

    connectEmailPlatform(clientId, platform, apiKey)
      -> organization OWNER/ADMIN check (no provider call for anyone else)
      -> provider check: Klaviyo GET /api/accounts, Omnisend GET /v5/brands/current
      -> Integration (account ID, timezone, currency from the provider)
         + EmailCredential (key encrypted with CREDENTIAL_ENCRYPTION_KEY)

- The key is sent only in a request header (`Authorization: Klaviyo-API-Key`
  or `X-API-KEY`), never in a URL, and error messages never repeat it.
- It is encrypted at rest by src/services/secret-box.ts. No GraphQL field
  returns it; `Integration.accountName` is the only thing shown back.
- An account already bound to another client cannot be taken over.
  Connecting the same account to the same client again replaces the key, which
  is how a key is rotated.
- If the provider reports a timezone that Intl does not recognize, the account
  falls back to UTC.
- Removing the integration deletes the stored key. Neither provider has an API
  to revoke a private key, so the removal dialog asks the user to delete it in
  Klaviyo or Omnisend as well.

Files:
- src/services/email-platforms.ts: provider checks and storage.
- src/email-resolvers.ts: the `connectEmailPlatform` mutation.
- tests/email-connections.test.ts: access, storage, rejection, takeover and removal.

Use a Klaviyo test account or an Omnisend trial while developing. Do not use a
live client's key.
