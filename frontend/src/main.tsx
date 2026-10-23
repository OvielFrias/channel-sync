import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ApolloProvider } from '@apollo/client/react';
import '@fontsource-variable/instrument-sans/wdth.css';
import '@fontsource-variable/geist-mono';
import './index.css';
import App from './App.tsx';
import { DemoModeProvider } from './context/DemoModeContext';
import { apollo } from './lib/apollo';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ApolloProvider client={apollo}>
      <DemoModeProvider>
        <App />
      </DemoModeProvider>
    </ApolloProvider>
  </StrictMode>,
);
