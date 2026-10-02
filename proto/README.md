
this tool is a mockup of sp tanstack 


to run
```
make run
```

this will run the software and will error if you do not have

js runtime
> (bun, node, deno) + npm

you will also need make https://man7.org/linux/man-pages/man1/make.1.html

# options
you can set 

## Client data (issue #5)

The backend now includes client memberships, admin controls, and a shared metric
import function. See [the connector and database guide](backend/docs/client-data.md)
for migration steps, permissions, GraphQL examples, and the Meta mapping contract.
## Meta Ads connector stub

The backend exposes `metaAdsInsights` through the existing Apollo `Query` resolver. It requires the same Bearer access token as the other authenticated data queries. Until Meta app access and credentials are ready, it returns synthetic daily account totals; `isMock` is `true` on every row. ROAS and cost per acquisition are derived from conversion value, spend, and conversions.

Example query:

```graphql
query MetaAdsInsights {
  metaAdsInsights {
    date
    spend
    impressions
    clicks
    conversions
    conversionValue
    roas
    cpa
    isMock
  }
}
```

The mock provider lives in `backend/src/services/meta-ads.ts` and can be replaced with a Meta Graph API-backed provider when the app review and credentials are available.
