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
    }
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
  query GetMetaAdsInsights {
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
`;

export const SYNC_META_INSIGHTS = gql`
  mutation SyncMetaInsights($integrationId: ID!, $isMock: Boolean) {
    syncMetaInsights(integrationId: $integrationId, isMock: $isMock)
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
