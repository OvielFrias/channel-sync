import { gql } from '@apollo/client';

export const ME = gql`
  query Me {
    me {
      id
      email
      role
      createdAt
    }
  }
`;

export const SIGNUP = gql`
  mutation Signup($email: String!, $password: String!) {
    signup(email: $email, password: $password) {
      accessToken
      refreshToken
      user {
        id
        email
        role
        createdAt
      }
    }
  }
`;

export const LOGIN = gql`
  mutation Login($email: String!, $password: String!) {
    login(email: $email, password: $password) {
      accessToken
      refreshToken
      user {
        id
        email
        role
        createdAt
      }
    }
  }
`;

export const REFRESH = gql`
  mutation Refresh($refreshToken: String!) {
    refresh(refreshToken: $refreshToken) {
      accessToken
      refreshToken
      user {
        id
        email
        role
        createdAt
      }
    }
  }
`;

export const LOGOUT = gql`
  mutation Logout($refreshToken: String) {
    logout(refreshToken: $refreshToken)
  }
`;

export const GET_CLIENTS = gql`
  query GetClients($limit: Int, $after: ID) {
    clients(limit: $limit, after: $after) {
      id
      name
      reportingTimezone
    }
  }
`;

export const CREATE_CLIENT = gql`
  mutation CreateClient($name: String!, $reportingTimezone: String!) {
    createClient(name: $name, reportingTimezone: $reportingTimezone) {
      id
      name
      reportingTimezone
    }
  }
`;

export const UPDATE_CLIENT = gql`
  mutation UpdateClient($id: ID!, $name: String!, $reportingTimezone: String!) {
    updateClient(id: $id, name: $name, reportingTimezone: $reportingTimezone) {
      id
      name
      reportingTimezone
    }
  }
`;

export const SET_CLIENT_MEMBERSHIP = gql`
  mutation SetClientMembership($clientId: ID!, $userId: ID!, $assigned: Boolean!) {
    setClientMembership(clientId: $clientId, userId: $userId, assigned: $assigned)
  }
`;

export const GET_INTEGRATIONS = gql`
  query GetIntegrations($clientId: ID!) {
    integrations(clientId: $clientId) {
      id
      clientId
      platform
      sourceAccountId
      sourceTimezone
      enabled
      connectionStatus
      installUrl
    }
  }
`;

export const GET_ALL_INTEGRATIONS = gql`
  query GetAllIntegrations {
    allIntegrations {
      id
      clientId
      platform
      sourceAccountId
      sourceTimezone
      enabled
      connectionStatus
      installUrl
    }
  }
`;

export const GET_SHOPIFY_SETUP = gql`
  query GetShopifySetup {
    shopifySetup {
      platformAppConfigured
      oauthPublicUrl
      appUrl
      redirectUrl
      webhookUrl
    }
  }
`;

export const CONNECT_SHOPIFY_STORE = gql`
  mutation ConnectShopifyStore(
    $clientId: ID!
    $shop: String!
    $sourceTimezone: String!
    $appClientId: String
    $appClientSecret: String
  ) {
    connectShopifyStore(
      clientId: $clientId
      shop: $shop
      sourceTimezone: $sourceTimezone
      appClientId: $appClientId
      appClientSecret: $appClientSecret
    ) {
      id
      clientId
      platform
      sourceAccountId
      sourceTimezone
      enabled
      connectionStatus
      installUrl
    }
  }
`;

export const GET_CLIENT_NOTES = gql`
  query GetClientNotes($clientId: ID!, $from: String!, $to: String!) {
    clientNotes(clientId: $clientId, from: $from, to: $to) {
      id
      clientId
      type
      title
      body
      startDate
      endDate
      url
      status
      result
      createdBy
      createdAt
      updatedAt
    }
  }
`;

export const CREATE_CLIENT_NOTE = gql`
  mutation CreateClientNote(
    $clientId: ID!, $type: ClientNoteType!, $title: String!, $body: String!,
    $startDate: String!, $endDate: String, $url: String, $status: String, $result: String
  ) {
    createClientNote(
      clientId: $clientId, type: $type, title: $title, body: $body,
      startDate: $startDate, endDate: $endDate, url: $url, status: $status, result: $result
    ) {
      id clientId type title body startDate endDate url status result createdBy createdAt updatedAt
    }
  }
`;

export const UPDATE_CLIENT_NOTE = gql`
  mutation UpdateClientNote(
    $id: ID!, $type: ClientNoteType!, $title: String!, $body: String!,
    $startDate: String!, $endDate: String, $url: String, $status: String, $result: String
  ) {
    updateClientNote(
      id: $id, type: $type, title: $title, body: $body,
      startDate: $startDate, endDate: $endDate, url: $url, status: $status, result: $result
    ) {
      id clientId type title body startDate endDate url status result createdBy createdAt updatedAt
    }
  }
`;

export const DELETE_CLIENT_NOTE = gql`
  mutation DeleteClientNote($id: ID!) {
    deleteClientNote(id: $id)
  }
`;

export const CREATE_INTEGRATION = gql`
  mutation CreateIntegration(
    $clientId: ID!
    $platform: String!
    $sourceAccountId: String!
    $sourceTimezone: String!
  ) {
    createIntegration(
      clientId: $clientId
      platform: $platform
      sourceAccountId: $sourceAccountId
      sourceTimezone: $sourceTimezone
    ) {
      id
      clientId
      platform
      sourceAccountId
      sourceTimezone
      enabled
      connectionStatus
      installUrl
    }
  }
`;

export const SET_INTEGRATION_ENABLED = gql`
  mutation SetIntegrationEnabled($id: ID!, $enabled: Boolean!) {
    setIntegrationEnabled(id: $id, enabled: $enabled) {
      id
      clientId
      platform
      sourceAccountId
      sourceTimezone
      enabled
      connectionStatus
      installUrl
    }
  }
`;

export const GET_METRICS = gql`
  query GetMetrics(
    $integrationId: ID!
    $metricKey: String!
    $granularity: String!
    $attributionKey: String!
    $currency: String!
    $from: String!
    $to: String!
    $isMock: Boolean
    $limit: Int
    $after: ID
  ) {
    metrics(
      integrationId: $integrationId
      metricKey: $metricKey
      granularity: $granularity
      attributionKey: $attributionKey
      currency: $currency
      from: $from
      to: $to
      isMock: $isMock
      limit: $limit
      after: $after
    ) {
      id
      integrationId
      metricKey
      granularity
      sourceKey
      attributionKey
      periodStart
      periodEnd
      valueScaled
      scale
      unit
      currency
      isMock
      importedAt
    }
  }
`;

export const GET_META_INSIGHTS = gql`
  query GetMetaAdsInsights($integrationId: ID) {
    metaAdsInsights(integrationId: $integrationId) {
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
`;

export const SYNC_META_INSIGHTS = gql`
  mutation SyncMetaInsights($integrationId: ID!, $isMock: Boolean) {
    syncMetaInsights(integrationId: $integrationId, isMock: $isMock)
  }
`;

export const GET_META_CONNECTION = gql`
  query GetMetaConnection {
    metaConnection {
      connected
      name
      updatedAt
    }
  }
`;

export const CONNECT_META = gql`
  mutation ConnectMeta($accessToken: String!) {
    connectMeta(accessToken: $accessToken) {
      connected
      name
      updatedAt
    }
  }
`;

export const GET_META_AD_ACCOUNTS = gql`
  query GetMetaAdAccounts {
    metaAdAccounts {
      id
      name
      currency
      timezone
      linkedClientId
    }
  }
`;

export const LINK_META_AD_ACCOUNT = gql`
  mutation LinkMetaAdAccount($clientId: ID!, $adAccountId: String!) {
    linkMetaAdAccount(clientId: $clientId, adAccountId: $adAccountId) {
      id
      clientId
      platform
      sourceAccountId
      sourceTimezone
      enabled
      connectionStatus
      installUrl
    }
  }
`;

export const GET_SHOPIFY_ORDERS = gql`
  query GetShopifyOrders($integrationId: ID!, $first: Int) {
    shopifyOrders(integrationId: $integrationId, first: $first) {
      id
      name
      createdAt
      financialStatus
      totalPrice
      totalDiscounts
      currency
    }
  }
`;

export const GET_SHOPIFY_INVENTORY = gql`
  query GetShopifyInventory($integrationId: ID!, $first: Int, $after: String) {
    shopifyInventory(integrationId: $integrationId, first: $first, after: $after) {
      nextCursor
      items {
        productId
        productTitle
        variantId
        variantTitle
        sku
        tracked
        quantity
      }
    }
  }
`;

export const SYNC_SHOPIFY_ORDERS = gql`
  mutation SyncShopifyOrders($integrationId: ID!, $days: Int) {
    syncShopifyOrders(integrationId: $integrationId, days: $days) {
      ordersSynced
      metricsImported
    }
  }
`;

export const RUN_STATS = gql`
  mutation RunStats($values: [Float!]!) {
    runStats(values: $values) {
      n
      mean
      median
      variance
      stddev
      min
      max
    }
  }
`;

export const RUN_REGRESSION = gql`
  mutation RunRegression($x: [Float!]!, $y: [Float!]!) {
    runRegression(x: $x, y: $y) {
      slope
      intercept
      r2
      n
    }
  }
`;

export const RUN_MARKOV = gql`
  mutation RunMarkov($sequence: [String!]!) {
    runMarkov(sequence: $sequence) {
      states
      matrix
      nextFromLast
    }
  }
`;

export const GET_DATASETS = gql`
  query GetDatasets {
    datasets {
      id
      name
      dataJson
      createdAt
    }
  }
`;

export const CREATE_DATASET = gql`
  mutation CreateDataset($name: String!, $dataJson: String!) {
    createDataset(name: $name, dataJson: $dataJson) {
      id
      name
      dataJson
      createdAt
    }
  }
`;

export const GET_JOBS = gql`
  query GetJobs {
    jobs {
      id
      type
      inputJson
      outputJson
      createdAt
    }
  }
`;

export const SEED_DEMO_DATA = gql`
  mutation SeedDemoData {
    seedDemoData
  }
`;

export const GET_CLIENT_OVERVIEW = gql`
  query GetClientOverview($clientId: ID!, $from: String!, $to: String!) {
    clientOverview(clientId: $clientId, from: $from, to: $to) {
      clientId
      from
      to
      currency
      mixedCurrency
      isMock
      hasShopify
      hasMeta
      days {
        date
        spend
        metaRevenue
        metaConversions
        impressions
        clicks
        revenue
        orders
        sessions
      }
      totals {
        spend
        revenue
        orders
        metaRevenue
        metaConversions
        impressions
        clicks
        sessions
        mer
        blendedCpa
        aov
        metaRoas
        ctr
        cpm
        conversionRate
      }
      previousTotals {
        spend
        revenue
        orders
        metaRevenue
        metaConversions
        impressions
        clicks
        sessions
        mer
        blendedCpa
        aov
        metaRoas
        ctr
        cpm
        conversionRate
      }
      channels {
        integrationId
        platform
        sourceAccountId
        spend
        revenue
        orders
        lastDataAt
      }
    }
  }
`;

export const GET_CLIENTS_OVERVIEW = gql`
  query GetClientsOverview($from: String!, $to: String!) {
    clientsOverview(from: $from, to: $to) {
      clientId
      currency
      mixedCurrency
      isMock
      hasShopify
      hasMeta
      lastDataAt
      totals {
        spend
        revenue
        orders
        metaRevenue
        metaConversions
        impressions
        clicks
        sessions
        mer
        blendedCpa
        aov
        metaRoas
        ctr
        cpm
        conversionRate
      }
      previousTotals {
        spend
        revenue
        orders
        metaRevenue
        metaConversions
        impressions
        clicks
        sessions
        mer
        blendedCpa
        aov
        metaRoas
        ctr
        cpm
        conversionRate
      }
    }
  }
`;

export const GET_STOCK_RUNWAY = gql`
  query GetStockRunway($clientId: ID!, $from: String!, $to: String!) {
    computeStockRunway(clientId: $clientId, from: $from, to: $to) {
      clientId
      status
      detail
      error
      daysOfStock
      dailyVelocity
      reorderLeadDays
      reorderDate
    }
  }
`;

export const GET_PROFIT_PER_ORDER = gql`
  query GetProfitPerOrder($clientId: ID!, $from: String!, $to: String!) {
    computeProfitPerOrder(clientId: $clientId, from: $from, to: $to) {
      clientId
      status
      detail
      error
      grossRevenue
      refunds
      netRevenue
      cogs
      profit
      orderCount
      profitPerOrder
      contributionMargin
    }
  }
`;

export const GET_FIXED_COSTS = gql`
  query GetFixedCosts($clientId: ID!, $from: String!, $to: String!) {
    computeFixedCosts(clientId: $clientId, from: $from, to: $to) {
      clientId
      status
      detail
      error
      fixedCosts
      days
      monthlyFixedCosts
      prorated
    }
  }
`;

export const GET_AD_SPEND = gql`
  query GetAdSpend($clientId: ID!, $from: String!, $to: String!) {
    computeAdSpend(clientId: $clientId, from: $from, to: $to) {
      clientId
      status
      detail
      error
      totalAdSpend
    }
  }
`;

export const GET_BREAK_EVEN_ROAS = gql`
  query GetBreakEvenRoAS($clientId: ID!, $from: String!, $to: String!) {
    computeBreakEvenRoAS(clientId: $clientId, from: $from, to: $to) {
      clientId
      status
      detail
      error
      grossRevenue
      cogs
      adSpend
      contributionMargin
      breakEvenRoAS
      orderCount
    }
  }
`;

export const GET_MAX_AFFORDABLE_CAC = gql`
  query GetMaxAffordableCAC($clientId: ID!, $from: String!, $to: String!) {
    computeMaxAffordableCAC(clientId: $clientId, from: $from, to: $to) {
      clientId
      status
      detail
      error
      grossProfit
      contributionMargin
      orderCount
      newCustomerCount
      paybackDays
      minCohortSize
      maxAffordableCAC
    }
  }
`;

export const GET_COST_COVERAGE = gql`
  query GetCostCoverage($clientId: ID!, $from: String!, $to: String!) {
    computeCostCoverage(clientId: $clientId, from: $from, to: $to) {
      clientId
      status
      detail
      error
      netSales
      cogsWithKnownCost
      coveragePercentage
      isEstimate
      salesDays
    }
  }
`;

export const GET_PAYMENT_FEES = gql`
  query GetPaymentFees($clientId: ID!, $from: String!, $to: String!) {
    computePaymentFees(clientId: $clientId, from: $from, to: $to) {
      clientId
      status
      detail
      error
      grossRevenue
      orderCount
      feeRate
      perOrderFee
      totalFees
    }
  }
`;

export const GET_CLIENT_CURRENCY = gql`
  query GetClientCurrency($clientId: ID!) {
    getClientCurrency(clientId: $clientId) {
      clientId
      status
      detail
      error
      currency
    }
  }
`;
