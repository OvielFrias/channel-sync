import { gql, type TypedDocumentNode } from '@apollo/client';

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

type OnboardingState = {
  tutorialVersion: number;
  dismissedAt: string | null;
  completedAt: string | null;
  restartedAt: string | null;
  lastStep: number;
};

export type OnboardingUpdate = {
  dismissed?: boolean;
  completed?: boolean;
  restart?: boolean;
  lastStep?: number;
};

export const GET_ONBOARDING_STATE: TypedDocumentNode<{ onboardingState: OnboardingState }> = gql`
  query GetOnboardingState {
    onboardingState {
      tutorialVersion
      dismissedAt
      completedAt
      restartedAt
      lastStep
    }
  }
`;

export const UPDATE_ONBOARDING: TypedDocumentNode<
  { updateOnboarding: OnboardingState },
  OnboardingUpdate
> = gql`
  mutation UpdateOnboarding($dismissed: Boolean, $completed: Boolean, $restart: Boolean, $lastStep: Int) {
    updateOnboarding(dismissed: $dismissed, completed: $completed, restart: $restart, lastStep: $lastStep) {
      tutorialVersion
      dismissedAt
      completedAt
      restartedAt
      lastStep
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
  query GetClients($organizationId: ID, $limit: Int, $after: ID) {
    clients(organizationId: $organizationId, limit: $limit, after: $after) {
      id
      organizationId
      name
      reportingTimezone
      openAlertCount
    }
  }
`;

export const CREATE_CLIENT = gql`
  mutation CreateClient($name: String!, $reportingTimezone: String!, $organizationId: ID) {
    createClient(name: $name, reportingTimezone: $reportingTimezone, organizationId: $organizationId) {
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
      accountName
    }
  }
`;

export const GET_ALL_INTEGRATIONS = gql`
  query GetAllIntegrations($organizationId: ID) {
    allIntegrations(organizationId: $organizationId) {
      id
      clientId
      platform
      sourceAccountId
      sourceTimezone
      enabled
      connectionStatus
      installUrl
      accountName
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

// What ChannelSync stores for one Shopify customer data request, as JSON for the store owner. Managers only.
// With its revision and the orders for the manager to check (never in the file), read together.
export const SHOPIFY_DATA_REQUEST_DOWNLOAD = gql`
  query ShopifyDataRequestDownload($clientId: ID!, $requestKey: ID!) {
    shopifyDataRequestDownload(clientId: $clientId, requestKey: $requestKey) { file exportRevision ordersToReview }
  }
`;

// Open Shopify customer data requests for the managed organization, oldest first.
export const OPEN_SHOPIFY_DATA_REQUESTS = gql`
  query OpenShopifyDataRequests($organizationId: ID, $offset: Int, $limit: Int) {
    openShopifyDataRequests(organizationId: $organizationId, offset: $offset, limit: $limit) {
      total
      items { requestKey clientId clientName receivedAt dueAt exportedAt customerUnidentified }
    }
  }
`;

// Records that a manager sent the export to the store owner and resolves the alert.
export const MARK_SHOPIFY_DATA_REQUEST_SENT = gql`
  mutation MarkShopifyDataRequestSent($clientId: ID!, $requestKey: ID!, $exportRevision: String!) {
    markShopifyDataRequestSent(clientId: $clientId, requestKey: $requestKey, exportRevision: $exportRevision)
  }
`;

export const GET_NOTIFICATIONS = gql`
  query GetNotifications($first: Int, $filter: NotificationFilter) {
    notifications(first: $first, filter: $filter) {
      edges {
        node {
          id
          clientId
          clientName
          severity
          title
          message
          metricType
          metricKey
          subjectKey
          currentValue
          previousValue
          thresholdValue
          valueScale
          currency
          thresholdOperator
          sourceAt
          createdAt
          resolvedAt
          read
          readAt
          dismissed
          destination {
            clientId
            path
          }
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
    notificationUnreadCount(filter: $filter)
  }
`;

export const MARK_NOTIFICATION_READ = gql`
  mutation MarkNotificationRead($id: ID!, $read: Boolean!) {
    markNotificationRead(id: $id, read: $read) {
      id
      read
      readAt
    }
  }
`;

export const MARK_ALL_NOTIFICATIONS_READ = gql`
  mutation MarkAllNotificationsRead($filter: NotificationFilter) {
    markAllNotificationsRead(filter: $filter)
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

export const DELETE_INTEGRATION = gql`
  mutation DeleteIntegration($id: ID!) {
    deleteIntegration(id: $id)
  }
`;

export const DELETE_CLIENT = gql`
  mutation DeleteClient($id: ID!, $confirmName: String!) {
    deleteClient(id: $id, confirmName: $confirmName)
  }
`;

export const GET_ORGANIZATIONS = gql`
  query GetOrganizations {
    organizations {
      id
      name
      myRole
    }
  }
`;

const MEMBER_FIELDS = 'userId email role createdAt';
const INVITE_FIELDS = 'id email role expiresAt createdAt';

export const GET_ORGANIZATION_MEMBERS = gql`
  query GetOrganizationMembers($organizationId: ID) {
    organizationMembers(organizationId: $organizationId) { ${MEMBER_FIELDS} }
  }
`;

export const GET_ORGANIZATION_INVITES = gql`
  query GetOrganizationInvites($organizationId: ID) {
    organizationInvites(organizationId: $organizationId) { ${INVITE_FIELDS} }
  }
`;

export const SET_ORGANIZATION_MEMBER = gql`
  mutation SetOrganizationMember($organizationId: ID, $email: String!, $role: OrganizationRole!) {
    setOrganizationMember(organizationId: $organizationId, email: $email, role: $role) { ${MEMBER_FIELDS} }
  }
`;

export const REMOVE_ORGANIZATION_MEMBER = gql`
  mutation RemoveOrganizationMember($organizationId: ID, $userId: ID!) {
    removeOrganizationMember(organizationId: $organizationId, userId: $userId)
  }
`;

export const CREATE_ORGANIZATION_INVITE = gql`
  mutation CreateOrganizationInvite($organizationId: ID, $email: String!, $role: OrganizationRole!) {
    createOrganizationInvite(organizationId: $organizationId, email: $email, role: $role) {
      token
      invite { ${INVITE_FIELDS} }
    }
  }
`;

export const REVOKE_ORGANIZATION_INVITE = gql`
  mutation RevokeOrganizationInvite($id: ID!) {
    revokeOrganizationInvite(id: $id)
  }
`;

/** Public: the invite page shows who the link is for before anyone signs in. */
export const GET_INVITATION = gql`
  query GetInvitation($token: String!) {
    invitation(token: $token) { organizationName email role expiresAt accountExists }
  }
`;

export const ACCEPT_ORGANIZATION_INVITE = gql`
  mutation AcceptOrganizationInvite($token: String!) {
    acceptOrganizationInvite(token: $token) { id name myRole }
  }
`;

export const SIGNUP_WITH_INVITE = gql`
  mutation SignupWithInvite($token: String!, $password: String!) {
    signupWithInvite(token: $token, password: $password) {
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

export const GET_CLIENT_EMAIL_PERFORMANCE = gql`
  query GetClientEmailPerformance($clientId: ID!, $from: String, $to: String) {
    clientEmailPerformance(clientId: $clientId, from: $from, to: $to) {
      integrationId
      platform
      accountName
      currency
      from
      to
      windowFrom
      windowTo
      revenue
      orders
      lastSyncedAt
      campaigns {
        id name revenue orders recipients opens clicks activityId sentAt audiences linkHandles
        suggestedFormat suggestedIntent suggestedBy suggestedProductIds format intent productIds reviewed taggedVia taggedBy
      }
      automations {
        id name revenue orders recipients opens clicks activityId sentAt audiences linkHandles
        suggestedFormat suggestedIntent suggestedBy suggestedProductIds format intent productIds reviewed taggedVia taggedBy
      }
    }
  }
`;

export const GET_CLIENT_EMAIL_INSIGHTS = gql`
  query GetClientEmailInsights($clientId: ID!, $metric: EmailInsightMetric) {
    clientEmailInsights(clientId: $clientId, metric: $metric) {
      integrationId
      from
      to
      groups { by rows { key sends value } }
      winningCombinations { key sends value }
      untriedCombinations { key firstSends secondSends }
    }
  }
`;

export const GET_CLIENT_SHOPIFY_PRODUCTS = gql`
  query GetClientShopifyProducts($clientId: ID!) {
    clientShopifyProducts(clientId: $clientId) { id title handle }
  }
`;

export const GET_EMAIL_ACTIVITY_CONTENT = gql`
  query GetEmailActivityContent($activityId: ID!) {
    emailActivityContent(activityId: $activityId)
  }
`;

export const TAG_EMAIL_ACTIVITY = gql`
  mutation TagEmailActivity($activityId: ID!, $input: EmailTagInput!) {
    tagEmailActivity(activityId: $activityId, input: $input)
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
  query GetMetaConnection($organizationId: ID) {
    metaConnection(organizationId: $organizationId) {
      connected
      name
      updatedAt
      expiresAt
    }
  }
`;

export const GET_APP_SETTINGS = gql`
  query GetAppSettings {
    appSettings {
      metaAppId
      hasMetaAppSecret
      metaRedirectUri
    }
  }
`;

export const UPDATE_META_APP_SETTINGS = gql`
  mutation UpdateMetaAppSettings($appId: String!, $appSecret: String) {
    updateMetaAppSettings(appId: $appId, appSecret: $appSecret) {
      metaAppId
      hasMetaAppSecret
      metaRedirectUri
    }
  }
`;

/** Returns the Facebook login URL; the callback lands on /settings/connections?meta=…. */
export const START_META_OAUTH = gql`
  mutation StartMetaOAuth($organizationId: ID) {
    startMetaOAuth(organizationId: $organizationId)
  }
`;

export const CONNECT_META = gql`
  mutation ConnectMeta($accessToken: String!, $organizationId: ID) {
    connectMeta(accessToken: $accessToken, organizationId: $organizationId) {
      connected
      name
      updatedAt
      expiresAt
    }
  }
`;

export const DISCONNECT_META = gql`
  mutation DisconnectMeta($organizationId: ID) {
    disconnectMeta(organizationId: $organizationId)
  }
`;

export const GET_META_AD_ACCOUNTS = gql`
  query GetMetaAdAccounts($organizationId: ID) {
    metaAdAccounts(organizationId: $organizationId) {
      id
      name
      currency
      timezone
      linkedClientId
    }
  }
`;

export const CONNECT_EMAIL_PLATFORM = gql`
  mutation ConnectEmailPlatform($clientId: ID!, $platform: String!, $apiKey: String!) {
    connectEmailPlatform(clientId: $clientId, platform: $platform, apiKey: $apiKey) {
      id
      clientId
      platform
      sourceAccountId
      sourceTimezone
      enabled
      connectionStatus
      installUrl
      accountName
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
  query GetShopifyInventory(
    $integrationId: ID!, $first: Int, $after: String, $search: String, $stock: InventoryStockFilter,
    $tracking: InventoryTrackingFilter, $sort: InventorySort, $variantId: ID
  ) {
    shopifyInventory(
      integrationId: $integrationId, first: $first, after: $after, search: $search,
      stock: $stock, tracking: $tracking, sort: $sort, variantId: $variantId
    ) {
      nextCursor
      totalCount
      filteredCount
      needsReorderCount
      nextStockOut
      truncated
      runwayAvailable
      computedAt
      items {
        productId
        productTitle
        variantId
        variantTitle
        sku
        tracked
        quantity
        stockPlan {
          velocity30 daysLeft stockOutDate leadTimeDays belowLeadTime
          reorderBy reorderNow needsReorder suggestedOrder
        }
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
  query GetDatasets($offset: Int, $limit: Int) {
    datasets(offset: $offset, limit: $limit) {
      id
      name
      dataJson
      createdAt
    }
  }
`;

export const DELETE_DATASET = gql`
  mutation DeleteDataset($id: ID!) {
    deleteDataset(id: $id)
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
      hasEmail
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
        emailRevenue
        emailOrders
        emailSends
      }
      emailCampaigns {
        date
        name
        activityId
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
        emailRevenue
        emailOrders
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
        emailRevenue
        emailOrders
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
  query GetClientsOverview($organizationId: ID, $from: String!, $to: String!) {
    clientsOverview(organizationId: $organizationId, from: $from, to: $to) {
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

/** Agency-wide thresholds; every signed-in user reads the same set. */
export const GET_ALERT_RULES = gql`
  query GetAlertRules {
    alertRules {
      roasDrop
      merFloor
      cpaCeiling
      stockDays
    }
  }
`;

export const UPDATE_ALERT_RULES = gql`
  mutation UpdateAlertRules($input: AlertRulesInput!) {
    updateAlertRules(input: $input) {
      roasDrop
      merFloor
      cpaCeiling
      stockDays
    }
  }
`;

/** Admin-only directory for Access & roles. */
export const GET_USERS = gql`
  query GetUsers {
    users {
      id
      email
      role
      clientIds
    }
  }
`;

const STOCK_ALERT_FIELDS = `
  id
  clientId
  clientName
  title
  message
  severity
  metricType
  metricKey
  subjectKey
  currentValue
  thresholdValue
  valueScale
  thresholdOperator
  sourceAt
  createdAt
  resolvedAt
`;

/** Open (unresolved) low-stock alerts; the dashboard cards flag the clients that have them. */
export const GET_STOCK_ALERTS = gql`
  query GetStockAlerts($clientId: ID) {
    stockAlerts(clientId: $clientId) { ${STOCK_ALERT_FIELDS} }
  }
`;

export const GET_STOCK_ALERT_RULES = gql`
  query GetStockAlertRules($clientId: ID!) {
    stockAlertRules(clientId: $clientId) {
      id
      clientId
      productKey
      thresholdUnits
      enabled
      createdAt
      updatedAt
    }
  }
`;

export const UPSERT_STOCK_ALERT_RULE = gql`
  mutation UpsertStockAlertRule($clientId: ID!, $input: StockAlertRuleInput!) {
    upsertStockAlertRule(clientId: $clientId, input: $input) {
      id
      clientId
      productKey
      thresholdUnits
      enabled
      createdAt
      updatedAt
    }
  }
`;

export const DELETE_STOCK_ALERT_RULE = gql`
  mutation DeleteStockAlertRule($id: ID!) {
    deleteStockAlertRule(id: $id)
  }
`;

/** Runs the low-stock check now instead of waiting for the daily sync. */
export const RUN_STOCK_ALERT_CHECK = gql`
  mutation RunStockAlertCheck {
    runStockAlertCheck { clientsChecked opened refreshed resolved failed }
  }
`;

/** The consent page for MCP sign-in (Claude). The backend refuses all of these to MCP tokens. */
export const GET_OAUTH_AUTHORIZATION_REQUEST = gql`
  query GetOAuthAuthorizationRequest($id: ID!) {
    oauthAuthorizationRequest(id: $id) { clientName redirectHost scopes expiresAt consentToken }
  }
`;

export const APPROVE_OAUTH_AUTHORIZATION = gql`
  mutation ApproveOAuthAuthorization($id: ID!, $consentToken: String!) {
    approveOAuthAuthorization(id: $id, consentToken: $consentToken)
  }
`;

export const DENY_OAUTH_AUTHORIZATION = gql`
  mutation DenyOAuthAuthorization($id: ID!, $consentToken: String!) {
    denyOAuthAuthorization(id: $id, consentToken: $consentToken)
  }
`;

export const GET_CONNECTED_APPS = gql`
  query GetConnectedApps {
    connectedApps { id clientName redirectHost createdAt lastUsedAt }
    mcpConnectorUrl
  }
`;

export const REVOKE_CONNECTED_APP = gql`
  mutation RevokeConnectedApp($id: ID!) {
    revokeConnectedApp(id: $id)
  }
`;

export const GET_CLIENT_BUSINESS_HEALTH = gql`
  query GetClientBusinessHealth($clientId: ID!, $from: String!, $to: String!, $paybackDays: Int! = 90) {
    clientBusinessHealth(clientId: $clientId, from: $from, to: $to) {
      clientId from to computedAt currency hasShopify hasMeta inventoryAvailable runwayAvailable marginStatus comparisonAvailable
      breakEvenRoas actualMetaRoas metaRoasAvailable metaCurrencyMismatch notReachable costCoverage isEstimate belowBreakEven fixedExpenses
      profitPerOrder {
        orderCount
        totals { netSales cogs shippingAndFulfilment paymentFees otherExpenses contributionBeforeAds adSpend contributionAfterAds fixedCosts netProfit }
        perOrder { netSales cogs shippingAndFulfilment paymentFees otherExpenses contributionBeforeAds adSpend contributionAfterAds fixedCosts netProfit }
        daily { day orderCount amounts { netSales cogs shippingAndFulfilment paymentFees otherExpenses contributionBeforeAds adSpend contributionAfterAds fixedCosts netProfit } }
        products { productId units netSales cogs contributionBeforeAds costCoverage }
        unallocated { netSales contributionBeforeAds }
      }
      cac(paybackDays: $paybackDays) {
        newCustomers guestOrdersExcluded actualNewCustomerCac maxAffordableCac cohortSize isFirstOrderFloor reason
      }
      stockRunway {
        variantId productTitle variantTitle sku quantity unitCost fallbackUnitCost variantLeadTimeDays
        velocity30 velocity7 daysLeft stockOutDate leadTimeDays belowLeadTime
      }
    }
  }
`;

export const GET_BUSINESS_SETTINGS = gql`
  query GetBusinessSettings($clientId: ID!) {
    clientExpenses(clientId: $clientId) { id name type amount startDate endDate }
    clientProductSettings(clientId: $clientId) { id productKey fallbackUnitCost leadTimeDays }
    clientBusinessDefaults(clientId: $clientId) { clientId defaultLeadTimeDays }
    clientBusinessHealthAlertRules(clientId: $clientId) { type enabled }
  }
`;

export const ADD_CLIENT_EXPENSE = gql`
  mutation AddClientExpense($clientId: ID!, $input: ClientExpenseInput!) {
    addClientExpense(clientId: $clientId, input: $input) { id name type amount startDate endDate }
  }
`;

export const END_CLIENT_EXPENSE = gql`
  mutation EndClientExpense($id: ID!, $endDate: String!) {
    endClientExpense(id: $id, endDate: $endDate) { id endDate }
  }
`;

export const REPLACE_CLIENT_EXPENSE = gql`
  mutation ReplaceClientExpense($id: ID!, $input: ClientExpenseInput!) {
    replaceClientExpense(id: $id, input: $input) { id name type amount startDate endDate }
  }
`;

export const UPSERT_PRODUCT_SETTING = gql`
  mutation UpsertProductSetting($clientId: ID!, $input: ProductSettingInput!) {
    upsertProductSetting(clientId: $clientId, input: $input) { id productKey fallbackUnitCost leadTimeDays }
  }
`;

export const SET_BUSINESS_DEFAULTS = gql`
  mutation SetBusinessDefaults($clientId: ID!, $input: ClientBusinessDefaultsInput!) {
    setClientBusinessDefaults(clientId: $clientId, input: $input) { clientId defaultLeadTimeDays }
  }
`;

export const GET_BUSINESS_HEALTH_SIGNALS = gql`
  query GetBusinessHealthSignals($organizationId: ID) {
    clientsBusinessHealthSignals(organizationId: $organizationId) {
      clientId computedAt runwayStatus breakEvenStatus belowBreakEven isEstimate lowRunwayCount
    }
  }
`;


export const SET_BUSINESS_HEALTH_ALERT_RULE = gql`
  mutation SetBusinessHealthAlertRule($clientId: ID!, $type: BusinessHealthAlertType!, $enabled: Boolean!) {
    setBusinessHealthAlertRule(clientId: $clientId, type: $type, enabled: $enabled) { type enabled }
  }
`;
