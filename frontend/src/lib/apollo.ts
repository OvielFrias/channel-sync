import { ApolloClient, ApolloLink, CombinedGraphQLErrors, HttpLink, InMemoryCache, from } from '@apollo/client';
import { SetContextLink } from '@apollo/client/link/context';
import { ErrorLink } from '@apollo/client/link/error';
import { from as fromPromise, mergeMap, throwError } from 'rxjs';
import { getAccessToken, hasRefreshToken, hasUnauthenticated, refreshSession } from './session';
import { handleDemoOperation } from './demoMode';

export const uri = import.meta.env.VITE_GRAPHQL_URL ?? 'http://localhost:4000/';
const http = new HttpLink({ uri });
const auth = new SetContextLink(({ headers }) => {
  const token = getAccessToken();
  return { headers: { ...headers, authorization: token ? `Bearer ${token}` : '' } };
});

// Login, signup and refresh never trigger a renewal of their own.
const NO_RETRY = new Set(['Login', 'Signup', 'Refresh']);

// Access tokens last minutes; on an UNAUTHENTICATED reply, renew once and replay the request.
const renew = new ErrorLink(({ error, operation, forward }) => {
  if (!CombinedGraphQLErrors.is(error) || !hasUnauthenticated(error.errors)) return;
  if (NO_RETRY.has(operation.operationName ?? '') || operation.getContext().retriedAfterRefresh || !hasRefreshToken()) return;
  return fromPromise(refreshSession(uri)).pipe(mergeMap(ok => {
    if (!ok) return throwError(() => error);
    operation.setContext({ retriedAfterRefresh: true });
    return forward(operation);
  }));
});

// First in the chain: in presentation mode it answers from sample data before anything reaches the server.
const demo = new ApolloLink((operation, forward) => handleDemoOperation(operation, forward));

export const apollo = new ApolloClient({
  link: from([demo, renew, auth, http]),
  cache: new InMemoryCache(),
});
