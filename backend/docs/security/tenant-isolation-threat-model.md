# ChannelSync tenant-isolation threat model

Author/owner: Oviel Frias. Prepared with AI assistance for individual review and explanation.
Assessment date: October 29, 2026. Implementation baseline: main `90640f5`.
Status: initial scoped assessment; no confirmed vulnerability claimed.

## Objective and scope

Protect each organization's client records and integration credentials from other organizations and from users whose current membership does not authorize an operation. This sprint focuses on GraphQL authorization and permission changes during an external email-account check.

Testing uses fictional users and temporary local databases. Provider responses are mocked. Production, real customer records, external-provider attacks, infrastructure penetration testing, and a complete application security certification are outside this assessment.

## Assets and actors

Assets: client metrics and expenses; product settings; notifications and personal receipts; organization memberships and invites; encrypted provider credentials; database integrity.

Actors: unauthenticated callers; organization OWNER and ADMIN; ANALYST with or without a client assignment; another organization's owner; platform ADMIN without organization membership; a formerly authorized user whose membership changes mid-request. A legitimate user can deliberately substitute resource identifiers.

Platform ADMIN and organization ADMIN are different roles. The former does not automatically grant client-resource access, but it does have cross-organization visibility through the `users` query: user IDs, email addresses, platform roles, and assigned client IDs. This operator directory is a privileged disclosure surface; its intended policy needs to be considered separately from client-resource isolation. No vulnerability is claimed from this behavior alone.

## Data flow and trust boundaries

1. Browser sends an untrusted GraphQL operation, resource IDs, and bearer token.
2. `context.ts` verifies the token and extracts identity. Identity alone does not establish current resource authority.
3. `access.ts` resolves the current user and organization/client memberships from the database.
4. A resolver applies the relevant scope before reading or mutating a resource.
5. Email connection checks authority before sending a credential to its fixed provider endpoint. An awaited provider request can outlive the caller's authorization.
6. The email resolver checks authority again inside the persistence transaction before storing the integration and encrypted credential.
7. GraphQL returns selected public connection metadata; credentials must not be returned.

Boundaries: browser/API; one organization/another; analyst/manager; API/external provider; application/persistent database. External responses and user-supplied IDs do not establish ownership.

## Permission matrix

This is the observed client/business-health policy, not a universal matrix for every endpoint.

| Actor | Read assigned client | Read other client in same organization | Manage client expenses/product settings or connect email | Access foreign organization client resources |
|---|---|---|---|---|
| Anonymous | Deny | Deny | Deny | Deny |
| Organization OWNER/ADMIN | Allow | Allow | Allow within that organization | Deny unless separately authorized there |
| ANALYST | Allow with both organization membership and client assignment | Deny without assignment | Deny | Deny |
| Platform ADMIN with no organization membership | Deny | Deny | Deny | Deny |
| User whose organization membership was removed | Deny | Deny | Deny | Deny |

List endpoints can legitimately return an empty list instead of FORBIDDEN; the invariant is absence of unauthorized data and effects. For notifications, an authorized reader changes only their own receipt. Membership administration and last-owner protection have additional operation-specific rules.

Operation-specific exceptions: `createIntegration` and `connectShopifyStore` require both platform ADMIN and organization OWNER/ADMIN authority; email connection requires the organization manager authority. `appSettings`, `updateMetaAppSettings`, `updateAlertRules`, and `users` require platform ADMIN. Alert-rule reads require authentication. These are observations of the implementation, not a recommendation to expand access.

## Threats, controls, and evidence

| ID | Threat and impact | Observed control | Existing evidence / this sprint |
|---|---|---|---|
| T1 | Substitute a foreign client/expense ID to disclose or alter another tenant's finances | Resource lookup includes organization/client scope | Existing `business-health-operations.test.ts` cross-organization case; not new sprint work |
| T2 | Analyst performs a manager-only mutation | `managedClient` requires current OWNER/ADMIN membership | Existing business-health and email-connection tests |
| T3 | Platform operator role bypasses tenant boundaries | Platform role alone supplies no managed-client grant | Existing organization, notification, and email tests |
| T4 | Membership revoked while email provider request is pending; stale authority persists credentials | Check before provider request and recheck inside persistence transaction | New deterministic tests for removal and demotion; results recorded separately |
| T5 | Denied operation creates an integration or replaces a credential | Scoped authorization before transactional storage | New T4 cases cover creation and rotation; compare all rows in the Integration and EmailCredential tables and verify the original rotation key survives |
| T6 | Integration secrets appear in API output or are taken over by another client | Selected response fields, encryption at rest, existing account-owner check | Existing email-connection encryption, rejection, and takeover tests |
| T7 | Mark another user's notification receipt through an identifier substitution | Caller identity determines receipt ownership and client scope | Existing notification-operation tests |

Priority: T1–T5 are high-impact confidentiality/integrity scenarios. These are threat hypotheses, not findings that an exploit exists.

## New test design: revocation during provider validation

Test four combinations: membership removal or demotion to ANALYST, each during either creation or key rotation. Each case uses a fresh owner and unique provider account; explicitly assert the account is unbound before setup so a takeover rejection cannot mask a missing recheck. Rotation cases first connect successfully using an original key, then attempt a different key for the same account. In the mocked provider request, commit the membership change once before returning a successful account response. Expect FORBIDDEN, no mutation data, unchanged Integration and EmailCredential tables, and (for rotation) the original decrypted key. Assert exactly one provider request for the denied operation. Existing successful cases and rotation setup supply positive controls. These snapshots cover those two tables, not the whole database.

The ordering is deterministic; no sleep or real provider call is needed. Tests exercise the real GraphQL schema, resolver, database checks, and transaction using Apollo's in-process execution. Revocation commits before the persistence transaction begins. The final authority check is a read followed by writes; these tests establish no locking or isolation guarantee for revocation between that read and the writes. They do not cover HTTP middleware, all database schedules, or equivalent Meta/Shopify flows. Revocation cannot undo a provider request already made while access was valid.

## Findings and limitations

- Existing protection and tests must be credited as prior work. This assessment adds threat documentation and regression coverage for a specific asynchronous authorization boundary.
- A passing test establishes the tested sequence, not general absence of vulnerabilities.
- Credential encryption does not prove safe key management, logging, or backup access. Those require a separate assessment.
- Follow-ups: map every GraphQL operation to an authority rule; evaluate bounded query/resource usage; test the same scenarios through HTTP; assess frontend cache clearing after account changes.
