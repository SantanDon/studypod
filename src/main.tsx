import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import '@fontsource-variable/source-sans-3/wght.css'
import '@fontsource-variable/source-sans-3/wght-italic.css'
import '@fontsource-variable/space-grotesk/wght.css'
import './index.css'

createRoot(document.getElementById("root")!).render(<App />);
