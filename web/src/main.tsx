import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, Navigate, Route, Routes } from "react-router-dom";
import type { Permission } from "../../shared/domain";
import "./styles/app.css";
import { AuthProvider, ToastProvider, useAuth } from "./lib/app";
import { ConfirmProvider, Empty, Loading } from "./components/ui";
import { Layout } from "./components/Layout";
import { ChangePasswordPage, ForcedPasswordChange, LoginPage } from "./pages/Auth";
import { DashboardPage } from "./pages/Dashboard";
import { AppointmentsPage, SchedulePage } from "./pages/Appointments";
import { PatientFormPage, PatientProfilePage, PatientsPage } from "./pages/Patients";
import {
  AttachmentsIndexPage, CaseSheetPage, CaseSheetsIndex, ChartPage, ChartsIndex, ConsultationPage, ConsultationsIndex, DiagnosisIndex, HistoryPage,
  NewCaseSheetPage, NewChartPage, PlansIndex, PrescriptionPage, PrescriptionsIndex, ReferralPage, ReferralsIndex, SessionsIndex, TreatmentPlanPage,
} from "./pages/Clinical";
import { BillingPage, ExpensesPage, InvoiceDetailPage, InvoicesPage, OutstandingPage, PaymentsPage, RefundsPage } from "./pages/Billing";
import { CataloguePage, DoctorsPage, StaffPage } from "./pages/Operations";
import { PrintCentrePage, ReceiptPrint, SchedulePrint, TestPrint } from "./pages/Print";
import { ReportsPage } from "./pages/Reports";
import { AuditPage, BackupDownloadPage, BackupsPage, SettingsPage, StoragePage, SyncPage, UsersPage } from "./pages/System";

function Need({ perm, children }: { perm: Permission; children: ReactNode }) {
  const { can } = useAuth();
  if (!can(perm)) return <Empty title="You don't have access to this page">Your role does not include this area. Ask the administrator if you need it. <Link to="/">Back to dashboard</Link></Empty>;
  return <>{children}</>;
}
const P = (perm: Permission, el: ReactNode) => <Need perm={perm}>{el}</Need>;

function App() {
  const { me, loading } = useAuth();
  if (loading) return <div style={{ minHeight: "100dvh", display: "grid", placeItems: "center" }}><Loading label="Opening clinic workspace…" /></div>;
  if (!me) return <LoginPage />;
  if (me.mustChangePassword) return <ForcedPasswordChange />;
  return (
    <Routes>
      <Route path="/print/receipt/:id" element={P("billing.view", <ReceiptPrint />)} />
      <Route path="/print/schedule/:id" element={P("appointments.view", <SchedulePrint />)} />
      <Route path="/print/test" element={P("print.use", <TestPrint />)} />
      <Route element={<Layout />}>
        <Route index element={<DashboardPage />} />
        <Route path="change-password" element={<ChangePasswordPage />} />
        <Route path="appointments" element={P("appointments.view", <AppointmentsPage />)} />
        <Route path="schedule" element={P("appointments.view", <SchedulePage />)} />

        <Route path="patients" element={P("patients.view", <PatientsPage />)} />
        <Route path="patients/new" element={P("patients.write", <PatientFormPage />)} />
        <Route path="patients/:id" element={P("patients.view", <PatientProfilePage />)} />
        <Route path="patients/:id/edit" element={P("patients.write", <PatientFormPage />)} />
        <Route path="case-files" element={P("patients.view", <PatientsPage mode="case-files" />)} />
        <Route path="patient-search" element={P("patients.view", <PatientsPage mode="search" />)} />

        <Route path="case-sheets" element={P("clinical.view", <CaseSheetsIndex />)} />
        <Route path="case-sheets/new" element={P("clinical.write", <NewCaseSheetPage />)} />
        <Route path="case-sheets/:id" element={P("clinical.view", <CaseSheetPage />)} />
        <Route path="medical-history" element={P("clinical.view", <HistoryPage kind="medical" />)} />
        <Route path="dental-history" element={P("clinical.view", <HistoryPage kind="dental" />)} />
        <Route path="dental-charts" element={P("clinical.view", <ChartsIndex />)} />
        <Route path="dental-charts/new" element={P("clinical.write", <NewChartPage />)} />
        <Route path="dental-charts/:id" element={P("clinical.view", <ChartPage />)} />
        <Route path="consultations" element={P("clinical.view", <ConsultationsIndex />)} />
        <Route path="consultations/:id" element={P("clinical.view", <ConsultationPage />)} />
        <Route path="diagnosis" element={P("clinical.view", <DiagnosisIndex />)} />
        <Route path="treatment-plans" element={P("clinical.view", <PlansIndex />)} />
        <Route path="treatment-plans/:id" element={P("clinical.view", <TreatmentPlanPage />)} />
        <Route path="treatment-history" element={P("clinical.view", <SessionsIndex />)} />
        <Route path="prescriptions" element={P("clinical.view", <PrescriptionsIndex />)} />
        <Route path="prescriptions/:id" element={P("clinical.view", <PrescriptionPage />)} />
        <Route path="referrals" element={P("clinical.view", <ReferralsIndex />)} />
        <Route path="referrals/:id" element={P("clinical.view", <ReferralPage />)} />
        <Route path="attachments" element={P("clinical.view", <AttachmentsIndexPage />)} />

        <Route path="billing" element={P("billing.write", <BillingPage />)} />
        <Route path="invoices" element={P("billing.view", <InvoicesPage />)} />
        <Route path="invoices/:id" element={P("billing.view", <InvoiceDetailPage />)} />
        <Route path="payments" element={P("billing.view", <PaymentsPage />)} />
        <Route path="outstanding" element={P("billing.view", <OutstandingPage />)} />
        <Route path="refunds" element={P("billing.view", <RefundsPage />)} />
        <Route path="expenses" element={P("expenses.view", <ExpensesPage />)} />

        <Route path="doctors" element={<DoctorsPage />} />
        <Route path="staff" element={P("staff.view", <StaffPage />)} />
        <Route path="catalogue" element={<CataloguePage />} />
        <Route path="print-centre" element={P("print.use", <PrintCentrePage />)} />

        <Route path="reports" element={<Navigate to="/reports/daily-collections" replace />} />
        <Route path="reports/:type" element={P("reports.daily", <ReportsPage />)} />

        <Route path="backups" element={P("backup.manage", <BackupsPage />)} />
        <Route path="backup-download" element={P("backup.manage", <BackupDownloadPage />)} />
        <Route path="sync" element={P("storage.view", <SyncPage />)} />
        <Route path="storage" element={P("storage.view", <StoragePage />)} />
        <Route path="audit" element={P("audit.view", <AuditPage />)} />
        <Route path="users" element={P("users.manage", <UsersPage />)} />
        <Route path="settings" element={P("settings.manage", <SettingsPage />)} />
        <Route path="*" element={<Empty title="Page not found"><Link to="/">Back to dashboard</Link></Empty>} />
      </Route>
    </Routes>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <ToastProvider>
        <AuthProvider>
          <ConfirmProvider>
            <App />
          </ConfirmProvider>
        </AuthProvider>
      </ToastProvider>
    </BrowserRouter>
  </StrictMode>,
);
