# Security Policy

ChannelSync stores store owners' order, refund and marketing data, and Shopify customer privacy requests. If you find a problem that could expose that data, let someone change it without permission, or break a privacy obligation, report it privately so it can be fixed before anyone else learns of it.

## How to report

- **Do not** open an issue or pull request, or post details in a shared chat channel.
- Send a private, one-to-one message to a maintainer (the repository owner or a team lead) on a channel you already use with them, such as direct message or email. Do not use a group chat. If you get no reply within 3 working days, message another maintainer. Include:
  - what you found and where (file and line, endpoint, or screen)
  - steps to reproduce, or a test that shows it
  - what an attacker could read or change, and which stores, clients or users it affects
  - whether you think it is being exploited now
- If you are unsure whether it is a security issue, report it anyway.

We aim to acknowledge reports within 3 working days. After looking into it, we will tell you whether we treat it as a security issue. If we do, we will tell you when the fix ships; if not, we will tell you why.

## What counts

In scope:

- Access to another organization's or client's data (tenant isolation, role and permission checks)
- Authentication, sessions, password reset, and MCP OAuth tokens
- Stored credentials: Shopify, Klaviyo, Omnisend and other provider tokens or app secrets
- Shopify webhooks: HMAC verification, privacy webhooks (`customers/data_request`, `customers/redact`, `shop/redact`) and data request exports
- Injection, unsafe GraphQL queries, or limits that can be bypassed
- Deployment configuration in this repo: Caddy, CSP, Docker and deploy scripts
- Secrets committed to the repository or its history

Out of scope:

- Issues that need an already compromised server or admin account
- Missing hardening with no realistic way to exploit it (still welcome as a normal issue)
- Problems in third-party services themselves (report those to the vendor)

## Testing rules

- Test only against a local or development environment, or a Shopify **development store** you control.
- Never use a real store owner's credentials, data or customers to test.
- Do not access, change or keep data that is not yours. If you reach real customer data by accident, stop, do not keep a copy, and say so in your report.
- No denial-of-service, spam or social engineering.

## Supported versions

Only the `main` branch and the current production deployment receive security fixes.

## Handling a report (for maintainers)

1. Acknowledge the report and record it privately (not in a public issue).
2. Assess impact: which data, which tenants, and whether it was used. If Shopify customer data or store data was exposed, check whether the store owner must be told.
3. Fix on a private branch, with a test that would have caught it.
4. Rotate any credential that may have leaked.
5. Ship the fix, then tell the reporter.
