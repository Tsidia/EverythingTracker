import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import './index.css'
import App from './App.tsx'
import { initServer } from './server'

// Registers the service worker with auto-update — on new deploys, the SW
// silently fetches the new bundle and swaps in on the next page load.
registerSW({ immediate: true })

// Server detection finishes before the first render: when the desktop app is
// serving this page, its data replaces the local store and everything renders
// from that. On GitHub Pages the probe fails in one quick round trip.
void initServer().finally(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
})
