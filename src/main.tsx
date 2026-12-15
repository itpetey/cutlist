import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import { App } from './App'
import './styles.css'

const root = document.getElementById('root')
if (!root) throw new Error('Root element not found')

// Pages are addressed by path (/ and /timber-profiles). The server answers
// each with the app, so a deep link or a refresh lands on the same page.
createRoot(root).render(
  <BrowserRouter>
    <App />
  </BrowserRouter>,
)
