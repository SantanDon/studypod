import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import './index.css'
import { API_BASE_URL } from './config/api'
import { createSessionFetch } from './lib/sessionFetch'

window.fetch = createSessionFetch(window.fetch.bind(window), API_BASE_URL, window.location.href);
createRoot(document.getElementById("root")!).render(<App />);

document.querySelectorAll<HTMLLinkElement>('link[data-optional-stylesheet]').forEach(link => {
  link.rel = 'stylesheet';
});
