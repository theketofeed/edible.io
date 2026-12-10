import * as Sentry from '@sentry/react'
import posthog from 'posthog-js'
import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { AuthProvider } from './context/AuthContext'
import './index.css'

const isDevGameRoute = import.meta.env.DEV && window.location.pathname === '/dev/game'

const posthogToken = import.meta.env.VITE_POSTHOG_TOKEN || ''
const posthogHost = import.meta.env.VITE_POSTHOG_HOST || 'https://eu.i.posthog.com'

if (!isDevGameRoute) {
	Sentry.init({
		dsn: 'https://709a7c45faedbcee5c9f943425dd44bc@o4511351278403584.ingest.de.sentry.io/4511351286530128',
		environment: 'production',
		tracesSampleRate: 0.1,
	})

	posthog.init(posthogToken, {
		api_host: posthogHost,
		capture_pageview: true
	})
}

ReactDOM.createRoot(document.getElementById('root')!).render(
	<React.StrictMode>
		{isDevGameRoute ? <App /> : (
			<AuthProvider>
				<App />
			</AuthProvider>
		)}
	</React.StrictMode>
)
