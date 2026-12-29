import '@xyflow/react/dist/style.css';
import './styles.css';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import type { ExplorerSnapshot } from './types.js';

declare global {
  interface Window {
    __KYNCODE_EXPLORER_DATA__?: ExplorerSnapshot;
  }
}

const rootEl = document.getElementById('kyncode-explorer-root');
const initialData = window.__KYNCODE_EXPLORER_DATA__;
if (rootEl && initialData) {
  createRoot(rootEl).render(<App initialData={initialData} />);
}
