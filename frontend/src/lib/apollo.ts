import { ApolloClient, ApolloLink, HttpLink, InMemoryCache, Observable, from } from '@apollo/client';
import { CombinedGraphQLErrors, ServerError } from '@apollo/client/errors';
import { SetContextLink } from '@apollo/client/link/context';
import { ErrorLink } from '@apollo/client/link/error';
import { RemoveTypenameFromVariablesLink } from '@apollo/client/link/remove-typename';
import { handleDemoOperation } from './demoMode';
import { graphqlUrl, readAccessToken, readRefreshToken, refreshSession } from './session';

const SKIP_REFRESH = new Set(['Login', 'Signup', 'SignupWithInvite', 'RequestPasswordReset', 'ResetPassword', 'Refresh', 'Logout']);

function isAuthFailure(error: unknown): boolean {
  if (ServerError.is(error)) return error.statusCode === 401;
  if (!CombinedGraphQLErrors.is(error)) return false;
  return error.errors.some((item) => item.extensions?.code === 'UNAUTHENTICATED');
}

function createLink() {
  const http = new HttpLink({ uri: graphqlUrl() });
  const auth = new SetContextLink((prev) => {
    const token = readAccessToken();
    const headers = prev.headers as Record<string, string> | undefined;
    return {
      headers: { ...headers, authorization: token ? `Bearer ${token}` : '' },
      accessToken: token,
    };
  });
  const refresh = new ErrorLink(({ error, operation, forward }) => {
    if (!isAuthFailure(error)) return;
    const context = operation.getContext();
    if (context.retried) return;
    if (operation.operationName && SKIP_REFRESH.has(operation.operationName)) return;
    const failedAccess = typeof context.accessToken === 'string' ? context.accessToken : null;
    if (!readRefreshToken() && readAccessToken() === failedAccess) return;
    operation.setContext({ retried: true });
    return new Observable((observer) => {
      let subscription: { unsubscribe(): void } | undefined;
      refreshSession(failedAccess).then(
        (ok) => {
          if (!ok) {
            observer.error(error);
            return;
          }
          subscription = forward(operation).subscribe(observer);
        },
        (reason: unknown) => observer.error(reason),
      );
      return () => subscription?.unsubscribe();
    });
  });
  // First, so presentation mode answers from sample data before anything reaches the server.
  const demo = new ApolloLink((operation, forward) => handleDemoOperation(operation, forward));
  const mutationInputs = ApolloLink.split(
    operation => operation.operationType === 'mutation',
    new RemoveTypenameFromVariablesLink(),
  );
  return from([demo, mutationInputs, refresh, auth, http]);
}

export function createApolloClient() {
  return new ApolloClient({
    link: createLink(),
    cache: new InMemoryCache(),
  });
}

export const apollo = createApolloClient();
