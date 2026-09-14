import { ApolloClient, HttpLink, InMemoryCache, from } from '@apollo/client';
import { SetContextLink } from '@apollo/client/link/context';

const http = new HttpLink({ uri: import.meta.env.VITE_GRAPHQL_URL ?? 'http://localhost:4000/' });
const auth = new SetContextLink(({ headers }) => {
  const token = localStorage.getItem('accessToken');
  return { headers: { ...headers, authorization: token ? `Bearer ${token}` : '' } };
});

export const apollo = new ApolloClient({
  link: from([auth, http]),
  cache: new InMemoryCache(),
});
