export const typeDefs = /* GraphQL */ `
  type User {
    id: String!
    email: String!
    role: UserRole!
    createdAt: String!
  }

  type AuthPayload {
    accessToken: String!
    refreshToken: String!
    user: User!
  }

  type Dataset {
    id: String!
    name: String!
    dataJson: String!
    createdAt: String!
  }

  type RegressionResult {
    slope: Float!
    intercept: Float!
    r2: Float!
    n: Int!
  }

  type StatsResult {
    n: Int!
    mean: Float!
    median: Float!
    variance: Float!
    stddev: Float!
    min: Float!
    max: Float!
  }

  type MarkovResult {
    states: [String!]!
    matrix: [[Float!]!]!
    nextFromLast: String!
  }

  type AnalysisJob {
    id: String!
    type: String!
    inputJson: String!
    outputJson: String!
    createdAt: String!
  }

  enum UserRole { USER ADMIN }
  enum OrganizationRole { OWNER ADMIN ANALYST }
  enum ClientNoteType { PROMO SITE_TEST OTHER }
  type Organization {
    id: ID!
    name: String!
    createdAt: String!
    myRole: OrganizationRole
    memberCount: Int!
    clientCount: Int!
  }
  type OrganizationMember {
    userId: ID!
    email: String!
    role: OrganizationRole!
    createdAt: String!
  }
  type Client { id: ID! organizationId: ID! name: String! reportingTimezone: String! }
  type ClientNote {
    id: ID!
    clientId: ID!
    type: ClientNoteType!
    title: String!
    body: String!
    startDate: String!
    endDate: String
    url: String
    status: String
    result: String
    createdBy: ID!
    createdAt: String!
    updatedAt: String!
  }
  type Integration {
    id: ID!
    clientId: ID!
    platform: String!
    sourceAccountId: String!
    sourceTimezone: String!
    enabled: Boolean!
  }
  type Metric {
    id: ID!
    integrationId: ID!
    metricKey: String!
    granularity: String!
    sourceKey: String!
    attributionKey: String!
    periodStart: String!
    periodEnd: String
    valueScaled: String!
    scale: Int!
    unit: String!
    currency: String!
    isMock: Boolean!
    importedAt: String!
  }
  type MetaAdsInsight {
    date: String!
    spend: Float!
    impressions: Int!
    clicks: Int!
    conversions: Float!
    conversionValue: Float!
    roas: Float!
    cpa: Float!
    isMock: Boolean!
  }
  type MetaConnection { connected: Boolean! name: String updatedAt: String expiresAt: String }
  # The App Secret is write-only: only whether one is saved is ever returned.
  type AppSettings { metaAppId: String hasMetaAppSecret: Boolean! metaRedirectUri: String }
  type MetaAdAccount { id: ID! name: String! currency: String! timezone: String! linkedClientId: ID }
  type MetaDayStats {
    day: String!
    currency: String
    isPartial: Boolean!
    spend: String
    impressions: String
    clicks: String
    linkClicks: String
    reach: String
    landingPageViews: String
    contentViews: String
    addsToCart: String
    checkoutsInitiated: String
    conversions: String
    conversionValue: String
    roas: Float
    cpa: Float
    ctr: Float
    cpc: Float
    cpm: Float
    frequency: Float
    costPerAddToCart: Float
    costPerCheckout: Float
  }
  type ShopifyOrder {
    id: ID!
    name: String!
    createdAt: String!
    financialStatus: String
    totalPrice: String!
    totalDiscounts: String!
    currency: String!
  }
  type ShopifyInventoryItem {
    productId: ID!
    productTitle: String!
    variantId: ID!
    variantTitle: String!
    sku: String
    tracked: Boolean!
    quantity: Int
  }
  type ShopifyInventoryPage { items: [ShopifyInventoryItem!]! nextCursor: String }
  # What the Shopify setup guide shows. Secrets and tokens are never returned.
  type ShopifySetupValues { appUrl: String redirectUrl: String scopes: String! }
  type ShopifyStoreSetup {
    integrationId: ID!
    shopDomain: String!
    sourceTimezone: String!
    "awaiting_credentials, awaiting_install, connected or missing_scopes"
    status: String!
    grantedScopes: String
    appUrl: String
    redirectUrl: String
    scopes: String!
    installUrl: String
  }
  type ShopifyOrderSync { ordersSynced: Int! metricsImported: Int! }
  type ShopifyDailySync { daysSynced: Int! metricsImported: Int! refundsImported: Int! }
  type ShopifyDayStats {
    day: String!
    currency: String
    grossSales: String
    discounts: String
    returns: String
    netSales: String
    orders: Int
    unitsSold: Int
    sessions: Int
    aov: Float
    cvr: Float
  }

  # One day (or, with day null, the whole range) summed across integrations in one currency.
  # A metric no integration reported is null, never zero. Ratios are computed on read.
  type TrendPoint {
    day: String
    metaSpend: Float
    metaLinkClicks: Float
    metaConversions: Float
    metaConversionValue: Float
    shopifyNetSales: Float
    shopifyOrders: Int
    roas: Float
    mer: Float
    cpa: Float
  }
  type TrendSeries { currency: String days: [TrendPoint!]! total: TrendPoint! }

  type Query {
    clients(limit: Int, after: ID): [Client!]!
    clientNotes(clientId: ID!, from: String!, to: String!): [ClientNote!]!
    integrations(clientId: ID!): [Integration!]!
    metrics(integrationId: ID!, metricKey: String!, granularity: String!,
      attributionKey: String!, currency: String!, from: String!, to: String!,
      isMock: Boolean, limit: Int, after: ID): [Metric!]!
    me: User
    organizations: [Organization!]!
    organizationMembers(organizationId: ID): [OrganizationMember!]!
    datasets: [Dataset!]!
    jobs: [AnalysisJob!]!
    metaAdsInsights: [MetaAdsInsight!]!
    appSettings: AppSettings!
    metaConnection: MetaConnection!
    metaAdAccounts: [MetaAdAccount!]!
    metaDailyStats(integrationId: ID!, from: String!, to: String!): [MetaDayStats!]!
    metaTodayInsights(integrationId: ID!): MetaDayStats!
    shopifyOrders(integrationId: ID!, first: Int): [ShopifyOrder!]!
    shopifyDailyStats(integrationId: ID!, from: String!, to: String!): [ShopifyDayStats!]!
    shopifyInventory(integrationId: ID!, first: Int, after: String): ShopifyInventoryPage!
    shopifySetupValues: ShopifySetupValues!
    shopifyStoreSetup(clientId: ID!): [ShopifyStoreSetup!]!
    clientTrends(clientId: ID, from: String!, to: String!): [TrendSeries!]!
  }

  type Mutation {
    createClient(name: String!, reportingTimezone: String!, organizationId: ID): Client!
    updateClient(id: ID!, name: String!, reportingTimezone: String!): Client!
    setClientMembership(clientId: ID!, userId: ID!, assigned: Boolean!): Boolean!
    createIntegration(clientId: ID!, platform: String!, sourceAccountId: String!, sourceTimezone: String!): Integration!
    setIntegrationEnabled(id: ID!, enabled: Boolean!): Integration!
    deleteIntegration(id: ID!): Boolean!
    deleteClient(id: ID!, confirmName: String!): Boolean!
    createClientNote(clientId: ID!, type: ClientNoteType!, title: String!, body: String!,
      startDate: String!, endDate: String, url: String, status: String, result: String): ClientNote!
    updateClientNote(id: ID!, type: ClientNoteType!, title: String!, body: String!,
      startDate: String!, endDate: String, url: String, status: String, result: String): ClientNote!
    deleteClientNote(id: ID!): Boolean!
    syncShopifyOrders(integrationId: ID!, days: Int): ShopifyOrderSync!
    syncShopifyDailyMetrics(integrationId: ID!, days: Int): ShopifyDailySync!
    registerShopifyStore(clientId: ID!, shopDomain: String!, appClientId: String!, appClientSecret: String!): ShopifyStoreSetup!
    signup(email: String!, password: String!): AuthPayload!
    login(email: String!, password: String!): AuthPayload!
    refresh(refreshToken: String!): AuthPayload!
    createOrganization(name: String!): Organization!
    setOrganizationMember(email: String!, role: OrganizationRole!, organizationId: ID): OrganizationMember!
    removeOrganizationMember(userId: ID!, organizationId: ID): Boolean!
    createDataset(name: String!, dataJson: String!): Dataset!
    runRegression(x: [Float!]!, y: [Float!]!): RegressionResult!
    runStats(values: [Float!]!): StatsResult!
    runMarkov(sequence: [String!]!): MarkovResult!
    updateMetaAppSettings(appId: String!, appSecret: String): AppSettings!
    startMetaOAuth: String!
    connectMeta(accessToken: String!): MetaConnection!
    linkMetaAdAccount(clientId: ID!, adAccountId: String!): Integration!
    syncMetaInsights(integrationId: ID!, isMock: Boolean, days: Int): Int!
    seedDemoData: Boolean!
  }
`;
