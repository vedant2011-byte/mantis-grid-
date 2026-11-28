import { Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { ProtectedRoute } from './lib/session';
import { LoginPage, RegisterPage, ForgotPasswordPage, ResetPasswordPage, VerifyEmailPage, OnboardingPage, NotFoundPage } from './pages/AuthPages';
import DashboardPage from './pages/Dashboard';
import FindLeadsPage from './pages/FindLeads';
import SearchDetailPage from './pages/SearchDetail';
import MapExplorerPage from './pages/MapExplorer';
import LeadsPage from './pages/Leads';
import LeadDetailPage from './pages/LeadDetail';
import ContactsPage from './pages/Contacts';
import AssistantPage from './pages/Assistant';
import CampaignsPage from './pages/Campaigns';
import CampaignDetailPage from './pages/CampaignDetail';
import PipelinePage from './pages/Pipeline';
import CreditsPage from './pages/Credits';
import BillingPage from './pages/Billing';
import IntegrationsPage from './pages/Integrations';
import SettingsPage from './pages/Settings';
import AdminPage from './pages/Admin';

function Shell({ children, adminOnly }: { children: React.ReactNode; adminOnly?: boolean }) {
  return (
    <ProtectedRoute adminOnly={adminOnly}>
      <AppShell>{children}</AppShell>
    </ProtectedRoute>
  );
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/verify-email" element={<VerifyEmailPage />} />
      <Route path="/onboarding" element={<ProtectedRoute><OnboardingPage /></ProtectedRoute>} />

      <Route path="/" element={<Navigate to="/dashboard" replace />} />
      <Route path="/dashboard" element={<Shell><DashboardPage /></Shell>} />
      <Route path="/find-leads" element={<Shell><FindLeadsPage /></Shell>} />
      <Route path="/find-leads/:searchId" element={<Shell><SearchDetailPage /></Shell>} />
      <Route path="/map" element={<Shell><MapExplorerPage /></Shell>} />
      <Route path="/leads" element={<Shell><LeadsPage /></Shell>} />
      <Route path="/leads/:id" element={<Shell><LeadDetailPage /></Shell>} />
      <Route path="/contacts" element={<Shell><ContactsPage /></Shell>} />
      <Route path="/assistant" element={<Shell><AssistantPage /></Shell>} />
      <Route path="/campaigns" element={<Shell><CampaignsPage /></Shell>} />
      <Route path="/campaigns/:id" element={<Shell><CampaignDetailPage /></Shell>} />
      <Route path="/pipeline" element={<Shell><PipelinePage /></Shell>} />
      <Route path="/credits" element={<Shell><CreditsPage /></Shell>} />
      <Route path="/billing" element={<Shell><BillingPage /></Shell>} />
      <Route path="/integrations" element={<Shell><IntegrationsPage /></Shell>} />
      <Route path="/settings" element={<Shell><SettingsPage /></Shell>} />
      <Route path="/settings/:tab" element={<Shell><SettingsPage /></Shell>} />
      <Route path="/admin" element={<Shell adminOnly><AdminPage /></Shell>} />
      <Route path="/admin/:tab" element={<Shell adminOnly><AdminPage /></Shell>} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
