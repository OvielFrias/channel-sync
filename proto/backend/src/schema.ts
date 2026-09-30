export const typeDefs = /* GraphQL */ `
  type User {
    id: String!
    email: String!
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

  type Query {
    me: User
    datasets: [Dataset!]!
    jobs: [AnalysisJob!]!
    metaAdsInsights: [MetaAdsInsight!]!
  }

  type Mutation {
    signup(email: String!, password: String!): AuthPayload!
    login(email: String!, password: String!): AuthPayload!
    refresh(refreshToken: String!): AuthPayload!
    createDataset(name: String!, dataJson: String!): Dataset!
    runRegression(x: [Float!]!, y: [Float!]!): RegressionResult!
    runStats(values: [Float!]!): StatsResult!
    runMarkov(sequence: [String!]!): MarkovResult!
  }
`;
