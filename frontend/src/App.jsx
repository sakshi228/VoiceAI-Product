import { Link, Navigate, Route, Routes, useParams } from 'react-router-dom'
import Layout from './components/Layout'
import { Button, Card, EmptyState } from './components/ui'
import Agents from './pages/Agents'
import AIAnalytics from './pages/AIAnalytics'
import AISettings from './pages/AISettings'
import CampaignAnalytics from './pages/CampaignAnalytics'
import CampaignDetail from './pages/CampaignDetail'
import CampaignList from './pages/CampaignList'
import CampaignPreview from './pages/CampaignPreview'
import NewCampaign from './pages/NewCampaign'
import Reschedule from './pages/Reschedule'
import Schedule from './pages/Schedule'
import Simulator from './pages/Simulator'

/** Old address /campaigns/:id/analytics now lives in the Campaign Analytics tab. */
function OldAnalyticsLink() {
  const { id } = useParams()
  return <Navigate to={`/analytics/${id}`} replace />
}

/** Old address /ai-performance is now /ai-analytics (keeps ?days=&campaign=). */
function OldAIPerformanceLink() {
  return <Navigate to={`/ai-analytics${window.location.search}`} replace />
}

function NotFound() {
  return (
    <Card>
      <EmptyState title="Page not found" text="This page doesn't exist." action={<Button as={Link} to="/">Back to campaigns</Button>} />
    </Card>
  )
}

export default function App() {
  return (
    <Routes>
      {/* full-screen green simulator, opened in its own tab from Campaign Preview */}
      <Route path="/simulator/:id" element={<Simulator />} />
      <Route element={<Layout />}>
        <Route path="/" element={<CampaignList />} />
        <Route path="/agents" element={<Agents />} />
        <Route path="/campaigns/new" element={<NewCampaign />} />
        <Route path="/campaigns/:id/analytics" element={<OldAnalyticsLink />} />
        <Route path="/analytics" element={<CampaignAnalytics />} />
        <Route path="/analytics/:id" element={<CampaignAnalytics />} />
        <Route path="/analytics/:id/preview" element={<CampaignPreview />} />
        <Route path="/details" element={<CampaignDetail />} />
        <Route path="/details/:id" element={<CampaignDetail />} />
        <Route path="/campaigns/:id/reschedule" element={<Reschedule />} />
        <Route path="/schedule" element={<Schedule />} />
        <Route path="/ai-analytics" element={<AIAnalytics />} />
        <Route path="/ai-performance" element={<OldAIPerformanceLink />} />
        <Route path="/ai-settings" element={<AISettings />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  )
}
