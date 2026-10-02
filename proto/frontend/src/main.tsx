import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ApolloProvider } from '@apollo/client/react';
import './index.css';
import App from './App.tsx';
import ShopifyPage from './ShopifyPage.tsx';
import { apollo } from './lib/apollo';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ApolloProvider client={apollo}>
      {/* No router yet: one extra path for the Shopify connector test page. */}
      {window.location.pathname === '/shopify' ? <ShopifyPage /> : <App />}
    </ApolloProvider>
  </StrictMode>,
);
