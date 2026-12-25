import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { MainLayout } from './components/MainLayout';
import { ProtectedRoute } from './components/ProtectedRoute';
import { LoginView } from './components/LoginView';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage';
import { ResetPasswordPage } from './pages/ResetPasswordPage';
import { ChangePasswordPage } from './pages/ChangePasswordPage';
import { ClinicSignupPage } from './pages/ClinicSignupPage';
import { LandingPage } from './pages/LandingPage';
import { PricingPage } from './pages/PricingPage';
import { AboutPage } from './pages/AboutPage';
import { ContactPage } from './pages/ContactPage';
import { EnquiriesPage } from './pages/EnquiriesPage';
import { PublicBookingPage } from './pages/PublicBookingPage';
import { AICalculator } from './pages/AICalculator';
import { Dashboard } from './pages/Dashboard';
import { Appointments } from './pages/Appointments';
import { WhatsAppSimulator } from './pages/WhatsAppSimulator';
import { Doctors } from './pages/Doctors';
import { Patients } from './pages/Patients';
import { WhatsAppConfigPage } from './pages/WhatsAppConfig';
import { SettingsPage } from './pages/Settings';
import { TenantsManagement } from './pages/TenantsManagement';
import { DatabaseSync } from './pages/DatabaseSync';
import { EmailSettings } from './pages/EmailSettings';
import { SubscriptionsManagement } from './pages/SubscriptionsManagement';
import { BillingPage } from './pages/BillingPage';
import { AuditLogsPage } from './pages/AuditLogsPage';
import { UsersManagement } from './pages/UsersManagement';
import { UserForm } from './pages/UserForm';
import { AppointmentForm } from './pages/AppointmentForm';
import { DoctorForm } from './pages/DoctorForm';
import { PatientForm } from './pages/PatientForm';
import { PatientHistoryPage } from './pages/PatientHistoryPage';
import { SpecializationsManagement } from './pages/SpecializationsManagement';
import { TenantForm } from './pages/TenantForm';
import { WebhookEvents } from './pages/WebhookEvents';
import { UnauthorizedPage } from './pages/UnauthorizedPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { getStoredUser } from './api/client';
import { ConfirmationProvider } from './context/ConfirmationContext';

/**
 * Role-aware root redirect component.
 * Directs Front Desk / Receptionist staff to live appointments queue,
 * and Super Admin / Clinic Admin to the main KPI dashboard.
 */
const HomeOrPortal: React.FC = () => {
  const user = getStoredUser();
  if (!user) {
    return <LandingPage />;
  }
  if (user.role === 'RECEPTIONIST') {
    return <Navigate to="/appointments" replace />;
  }
  return <Navigate to="/dashboard" replace />;
};

/**
 * Main Application Routing Specification
 * Implements client-side routing, protected role-based layouts,
 * and granular screen permission checks adhering to CODING_STANDARDS.md.
 */
export const App: React.FC = () => {
  return (
    <BrowserRouter>
      <ConfirmationProvider>
        <Routes>
          {/* Public Marketing & Authentication Routes */}
          <Route path="/" element={<HomeOrPortal />} />
          <Route path="/pricing" element={<PricingPage />} />
          <Route path="/about" element={<AboutPage />} />
          <Route path="/contact" element={<ContactPage />} />
          <Route path="/book/:tenantSchema" element={<PublicBookingPage />} />
          <Route path="/login" element={<LoginView />} />
          <Route path="/signup" element={<ClinicSignupPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />

          {/* Authenticated Application Routes wrapped in MainLayout */}
          <Route
            element={
              <ProtectedRoute>
                <MainLayout />
              </ProtectedRoute>
            }
          >
            <Route path="change-password" element={<ChangePasswordPage />} />

            {/* Core Routed Pages */}
            <Route
              path="dashboard"
              element={
                <ProtectedRoute allowedRoles={['SUPER_ADMIN', 'CLINIC_ADMIN']}>
                  <Dashboard />
                </ProtectedRoute>
              }
            />

            <Route
              path="tenants"
              element={
                <ProtectedRoute allowedRoles={['SUPER_ADMIN']}>
                  <TenantsManagement />
                </ProtectedRoute>
              }
            />

            <Route
              path="subscriptions"
              element={
                <ProtectedRoute allowedRoles={['SUPER_ADMIN']}>
                  <SubscriptionsManagement />
                </ProtectedRoute>
              }
            />

            <Route
              path="billing"
              element={
                <ProtectedRoute allowedRoles={['SUPER_ADMIN', 'CLINIC_ADMIN']}>
                  <BillingPage />
                </ProtectedRoute>
              }
            />

            <Route
              path="audit-logs"
              element={
                <ProtectedRoute allowedRoles={['SUPER_ADMIN']}>
                  <AuditLogsPage />
                </ProtectedRoute>
              }
            />

            <Route
              path="enquiries"
              element={
                <ProtectedRoute allowedRoles={['SUPER_ADMIN']}>
                  <EnquiriesPage />
                </ProtectedRoute>
              }
            />

            <Route
              path="ai-calculator"
              element={
                <ProtectedRoute allowedRoles={['SUPER_ADMIN']}>
                  <AICalculator />
                </ProtectedRoute>
              }
            />

            <Route
              path="db-sync"
              element={
                <ProtectedRoute allowedRoles={['SUPER_ADMIN']}>
                  <DatabaseSync />
                </ProtectedRoute>
              }
            />

            <Route
              path="email-settings"
              element={
                <ProtectedRoute allowedRoles={['SUPER_ADMIN']}>
                  <EmailSettings />
                </ProtectedRoute>
              }
            />

            <Route
              path="tenants/new"
              element={
                <ProtectedRoute allowedRoles={['SUPER_ADMIN']}>
                  <TenantForm />
                </ProtectedRoute>
              }
            />

            <Route
              path="tenants/:id/edit"
              element={
                <ProtectedRoute allowedRoles={['SUPER_ADMIN']}>
                  <TenantForm />
                </ProtectedRoute>
              }
            />

            <Route
              path="users"
              element={
                <ProtectedRoute allowedRoles={['SUPER_ADMIN', 'CLINIC_ADMIN']}>
                  <UsersManagement />
                </ProtectedRoute>
              }
            />

            <Route
              path="users/new"
              element={
                <ProtectedRoute allowedRoles={['SUPER_ADMIN', 'CLINIC_ADMIN']}>
                  <UserForm />
                </ProtectedRoute>
              }
            />

            <Route
              path="users/:id/edit"
              element={
                <ProtectedRoute allowedRoles={['SUPER_ADMIN', 'CLINIC_ADMIN']}>
                  <UserForm />
                </ProtectedRoute>
              }
            />

            <Route
              path="appointments"
              element={
                <ProtectedRoute requiredScreen="appointments" requiredAction="view">
                  <Appointments />
                </ProtectedRoute>
              }
            />

            <Route
              path="appointments/new"
              element={
                <ProtectedRoute requiredScreen="appointments" requiredAction="create">
                  <AppointmentForm />
                </ProtectedRoute>
              }
            />

            <Route
              path="appointments/:id/edit"
              element={
                <ProtectedRoute requiredScreen="appointments" requiredAction="edit">
                  <AppointmentForm />
                </ProtectedRoute>
              }
            />

            <Route
              path="simulator"
              element={
                <ProtectedRoute requiredScreen="simulator" requiredAction="view">
                  <WhatsAppSimulator />
                </ProtectedRoute>
              }
            />

            <Route
              path="doctors"
              element={
                <ProtectedRoute requiredScreen="doctors" requiredAction="view">
                  <Doctors />
                </ProtectedRoute>
              }
            />

            <Route
              path="doctors/new"
              element={
                <ProtectedRoute requiredScreen="doctors" requiredAction="create">
                  <DoctorForm />
                </ProtectedRoute>
              }
            />

            <Route
              path="doctors/:id/edit"
              element={
                <ProtectedRoute requiredScreen="doctors" requiredAction="edit">
                  <DoctorForm />
                </ProtectedRoute>
              }
            />

            <Route
              path="specializations"
              element={
                <ProtectedRoute allowedRoles={['SUPER_ADMIN', 'CLINIC_ADMIN']}>
                  <SpecializationsManagement />
                </ProtectedRoute>
              }
            />

            <Route
              path="patients"
              element={
                <ProtectedRoute requiredScreen="patients" requiredAction="view">
                  <Patients />
                </ProtectedRoute>
              }
            />

            <Route
              path="patients/new"
              element={
                <ProtectedRoute requiredScreen="patients" requiredAction="create">
                  <PatientForm />
                </ProtectedRoute>
              }
            />

            <Route
              path="patients/:id/edit"
              element={
                <ProtectedRoute requiredScreen="patients" requiredAction="edit">
                  <PatientForm />
                </ProtectedRoute>
              }
            />

            <Route
              path="patients/:id/history"
              element={
                <ProtectedRoute requiredScreen="patients" requiredAction="view">
                  <PatientHistoryPage />
                </ProtectedRoute>
              }
            />

            <Route
              path="whatsapp-config"
              element={
                <ProtectedRoute allowedRoles={['SUPER_ADMIN']}>
                  <WhatsAppConfigPage />
                </ProtectedRoute>
              }
            />

            <Route
              path="webhook-events"
              element={
                <ProtectedRoute allowedRoles={['SUPER_ADMIN', 'CLINIC_ADMIN']}>
                  <WebhookEvents />
                </ProtectedRoute>
              }
            />

            <Route
              path="settings"
              element={
                <ProtectedRoute allowedRoles={['SUPER_ADMIN', 'CLINIC_ADMIN']}>
                  <SettingsPage />
                </ProtectedRoute>
              }
            />
          </Route>

          {/* Dedicated 401 Unauthorized / Access Denied Route */}
          <Route path="/unauthorized" element={<UnauthorizedPage />} />

          {/* Dedicated 404 Not Found Catch-All Route */}
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </ConfirmationProvider>
    </BrowserRouter>
  );
};

export default App;
