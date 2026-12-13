import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource-variable/dm-sans';
import '@fontsource-variable/space-grotesk';
import App from './App';
import VaultApp from './Accounts';
import { ACCOUNT_MODE } from './config';
import './styles.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>{ACCOUNT_MODE ? <VaultApp /> : <App />}</React.StrictMode>,
);
