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
    connectionStatus: String!
    installUrl: String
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
  type MetaConnection { connected: Boolean! name: String updatedAt: String }
  type ShopifySetup {
    platformAppConfigured: Boolean!
    oauthPublicUrl: String
    appUrl: String
    redirectUrl: String
    webhookUrl: String
  }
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

  type ClientOverviewDay {
    date: String!
    spend: Float!
    metaRevenue: Float!
    metaConversions: Float!
    impressions: Float!
    clicks: Float!
    revenue: Float!
    orders: Float!
    sessions: Float
  }

  type ClientOverviewTotals {
    spend: Float!
    revenue: Float!
    orders: Float!
    metaRevenue: Float!
    metaConversions: Float!
    impressions: Float!
    clicks: Float!
    sessions: Float
    mer: Float
    blendedCpa: Float
    aov: Float
    metaRoas: Float
    ctr: Float
    cpm: Float
    conversionRate: Float
  }

  type ClientChannelSummary {
    integrationId: ID!
    platform: String!
    sourceAccountId: String!
    spend: Float!
    revenue: Float!
    orders: Float!
    lastDataAt: String
  }

  type ClientOverview {
    clientId: ID!
    from: String!
    to: String!
    currency: String
    mixedCurrency: Boolean!
    isMock: Boolean!
    hasShopify: Boolean!
    hasMeta: Boolean!
    days: [ClientOverviewDay!]!
    totals: ClientOverviewTotals!
    previousTotals: ClientOverviewTotals!
    channels: [ClientChannelSummary!]!
  }

  type ClientOverviewSummary {
    clientId: ID!
    currency: String
    mixedCurrency: Boolean!
    isMock: Boolean!
    hasShopify: Boolean!
    hasMeta: Boolean!
    totals: ClientOverviewTotals!
    previousTotals: ClientOverviewTotals!
    lastDataAt: String     # latest lastDataAt across the client's enabled integrations, null if none
  }

  # CFO Computation Endpoints (Phase 1: placeholders, Phase 2: real computations)
  type CFOEndpointResult {
    error: String
    detail: String
    clientId: ID!
    status: String
  }

  type ComputeStockRunwayResult {
    error: String
    detail: String
    clientId: ID!
    status: String
    daysOfStock: Float
    dailyVelocity: Float
    reorderLeadDays: Int
    reorderDate: String
  }
  type ComputeProfitPerOrderResult {
    error: String
    detail: String
    clientId: ID!
    status: String
    grossRevenue: Float
    refunds: Float
    netRevenue: Float
    cogs: Float
    profit: Float
    orderCount: Int
    profitPerOrder: Float
    contributionMargin: Float
  }
  type ComputeFixedCostsResult {
    error: String
    detail: String
    clientId: ID!
    status: String
    fixedCosts: Float
    days: Int
    monthlyFixedCosts: Float
    prorated: Float
  }
  type ComputeAdSpendResult {
    error: String
    detail: String
    clientId: ID!
    status: String
    totalAdSpend: Float
  }
  type ComputeBreakEvenRoASResult {
    error: String
    detail: String
    clientId: ID!
    status: String
    grossRevenue: Float
    cogs: Float
    adSpend: Float
    contributionMargin: Float
    breakEvenRoAS: Float
    orderCount: Int
  }
  type ComputeMaxAffordableCACResult {
    error: String
    detail: String
    clientId: ID!
    status: String
    grossProfit: Float
    contributionMargin: Float
    orderCount: Int
    newCustomerCount: Float
    paybackDays: Int
    minCohortSize: Int
    maxAffordableCAC: Float
  }
  type ComputeCostCoverageResult {
    error: String
    detail: String
    clientId: ID!
    status: String
    netSales: Float
    cogsWithKnownCost: Float
    coveragePercentage: Float
    isEstimate: Boolean
    salesDays: Int
  }
  type ComputePaymentFeesResult {
    error: String
    detail: String
    clientId: ID!
    status: String
    grossRevenue: Float
    orderCount: Int
    feeRate: Float
    perOrderFee: Float
    totalFees: Float
  }
  type GetClientCurrencyResult {
    error: String
    detail: String
    clientId: ID!
    status: String
    currency: String
  }

  type Query {
    clients(limit: Int, after: ID): [Client!]!
    clientOverview(clientId: ID!, from: String!, to: String!): ClientOverview!
    clientsOverview(from: String!, to: String!): [ClientOverviewSummary!]!
    clientNotes(clientId: ID!, from: String!, to: String!): [ClientNote!]!
    integrations(clientId: ID!): [Integration!]!
    allIntegrations: [Integration!]!
    shopifySetup: ShopifySetup!
    metrics(integrationId: ID!, metricKey: String!, granularity: String!,
      attributionKey: String!, currency: String!, from: String!, to: String!,
      isMock: Boolean, limit: Int, after: ID): [Metric!]!
    me: User
    organizations: [Organization!]!
    organizationMembers(organizationId: ID): [OrganizationMember!]!
    datasets: [Dataset!]!
    jobs: [AnalysisJob!]!
    metaAdsInsights(integrationId: ID): [MetaAdsInsight!]!
    metaConnection: MetaConnection!
    metaAdAccounts: [MetaAdAccount!]!
    metaDailyStats(integrationId: ID!, from: String!, to: String!): [MetaDayStats!]!
    metaTodayInsights(integrationId: ID!): MetaDayStats!
    shopifyOrders(integrationId: ID!, first: Int): [ShopifyOrder!]!
    shopifyDailyStats(integrationId: ID!, from: String!, to: String!): [ShopifyDayStats!]!
    shopifyInventory(integrationId: ID!, first: Int, after: String): ShopifyInventoryPage!
    # CFO Computation Queries (Phase 1: not implemented yet)
    computeStockRunway(clientId: ID!, from: String!, to: String!): ComputeStockRunwayResult!
    computeProfitPerOrder(clientId: ID!, from: String!, to: String!): ComputeProfitPerOrderResult!
    computeFixedCosts(clientId: ID!, from: String!, to: String!): ComputeFixedCostsResult!
    computeAdSpend(clientId: ID!, from: String!, to: String!): ComputeAdSpendResult!
    computeBreakEvenRoAS(clientId: ID!, from: String!, to: String!): ComputeBreakEvenRoASResult!
    computeMaxAffordableCAC(clientId: ID!, from: String!, to: String!): ComputeMaxAffordableCACResult!
    computeCostCoverage(clientId: ID!, from: String!, to: String!): ComputeCostCoverageResult!
    computePaymentFees(clientId: ID!, from: String!, to: String!): ComputePaymentFeesResult!
    getClientCurrency(clientId: ID!): GetClientCurrencyResult!
  }

  type Mutation {
    createClient(name: String!, reportingTimezone: String!, organizationId: ID): Client!
    updateClient(id: ID!, name: String!, reportingTimezone: String!): Client!
    setClientMembership(clientId: ID!, userId: ID!, assigned: Boolean!): Boolean!
    createIntegration(clientId: ID!, platform: String!, sourceAccountId: String!, sourceTimezone: String!): Integration!
    connectShopifyStore(clientId: ID!, shop: String!, sourceTimezone: String!,
      appClientId: String, appClientSecret: String): Integration!
    setIntegrationEnabled(id: ID!, enabled: Boolean!): Integration!
    createClientNote(clientId: ID!, type: ClientNoteType!, title: String!, body: String!,
      startDate: String!, endDate: String, url: String, status: String, result: String): ClientNote!
    updateClientNote(id: ID!, type: ClientNoteType!, title: String!, body: String!,
      startDate: String!, endDate: String, url: String, status: String, result: String): ClientNote!
    deleteClientNote(id: ID!): Boolean!
    syncShopifyOrders(integrationId: ID!, days: Int): ShopifyOrderSync!
    syncShopifyDailyMetrics(integrationId: ID!, days: Int): ShopifyDailySync!
    signup(email: String!, password: String!): AuthPayload!
    login(email: String!, password: String!): AuthPayload!
    refresh(refreshToken: String!): AuthPayload!
    logout(refreshToken: String): Boolean!
    createOrganization(name: String!): Organization!
    setOrganizationMember(email: String!, role: OrganizationRole!, organizationId: ID): OrganizationMember!
    removeOrganizationMember(userId: ID!, organizationId: ID): Boolean!
    createDataset(name: String!, dataJson: String!): Dataset!
    runRegression(x: [Float!]!, y: [Float!]!): RegressionResult!
    runStats(values: [Float!]!): StatsResult!
    runMarkov(sequence: [String!]!): MarkovResult!
    connectMeta(accessToken: String!): MetaConnection!
    linkMetaAdAccount(clientId: ID!, adAccountId: String!): Integration!
    syncMetaInsights(integrationId: ID!, isMock: Boolean, days: Int): Int!
    seedDemoData: Boolean!
  }
`;
