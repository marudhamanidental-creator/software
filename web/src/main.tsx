import { lazy, StrictMode, Suspense, useEffect, type ComponentType, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, Navigate, Route, Routes, useParams } from "react-router-dom";
import type { Permission } from "../../shared/domain";
import "./styles/app.css";
import { AuthProvider, ToastProvider, useAuth } from "./lib/app";
import { ConfirmProvider, Empty, Loading } from "./components/ui";
import { Layout } from "./components/Layout";
import { ChangePasswordPage, ForcedPasswordChange, LoginPage } from "./pages/Auth";
import { DashboardPage } from "./pages/Dashboard";
import { installEnterNavigation } from "./lib/enterNav";
import { registerServiceWorker } from "./lib/pwa";

installEnterNavigation();
registerServiceWorker();

/**
 * Screens other than sign-in and the dashboard load on demand, so the first load is small.
 * If a deploy replaced the files while this tab was open, the old file is gone: reload once to get the new version.
 */
function lz<M extends Record<string, unknown>>(load: () => Promise<M>, name: keyof M) {
  return lazy(() => load().then((m) => { sessionStorage.removeItem("chunkReload"); return { default: m[name] as ComponentType<any> }; }).catch((e) => {
    if (!sessionStorage.getItem("chunkReload")) { sessionStorage.setItem("chunkReload", "1"); window.location.reload(); return new Promise<never>(() => {}); }
    throw e;
  }));
}
const pages = {
  patients: () => import("./pages/Patients"), billing: () => import("./pages/Billing"), ops: () => import("./pages/Operations"),
  print: () => import("./pages/Print"), forms: () => import("./pages/Forms"), simple: () => import("./pages/Simple"),
  reports: () => import("./pages/Reports"), system: () => import("./pages/System"), guide: () => import("./pages/Guide"),
};
const PatientFormPage = lz(pages.patients, "PatientFormPage"), PatientProfilePage = lz(pages.patients, "PatientProfilePage"), PatientsPage = lz(pages.patients, "PatientsPage");
const InvoiceDetailPage = lz(pages.billing, "InvoiceDetailPage");
const CataloguePage = lz(pages.ops, "CataloguePage"), DoctorsPage = lz(pages.ops, "DoctorsPage");
const PrintCentrePage = lz(pages.print, "PrintCentrePage"), ReceiptPrint = lz(pages.print, "ReceiptPrint"), TestPrint = lz(pages.print, "TestPrint");
const BillPrint = lz(pages.forms, "BillPrint"), CaseSheetPrint = lz(pages.forms, "CaseSheetPrint"), PrescriptionPrint = lz(pages.forms, "PrescriptionPrint");
const BillsPage = lz(pages.simple, "BillsPage"), CaseSheetDeskPage = lz(pages.simple, "CaseSheetDeskPage"), PrescriptionPadPage = lz(pages.simple, "PrescriptionPadPage"), SimpleBillingPage = lz(pages.simple, "SimpleBillingPage");
const ReportsPage = lz(pages.reports, "ReportsPage");
const AuditPage = lz(pages.system, "AuditPage"), BackupDownloadPage = lz(pages.system, "BackupDownloadPage"), BackupsPage = lz(pages.system, "BackupsPage"), SettingsPage = lz(pages.system, "SettingsPage"), StoragePage = lz(pages.system, "StoragePage"), SyncPage = lz(pages.system, "SyncPage"), UsersPage = lz(pages.system, "UsersPage");
const GuidePage = lz(pages.guide, "GuidePage");

/** After sign-in, quietly fetch the everyday screens in the background so the first click on them is instant. */
function usePrefetch(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const run = () => { for (const k of ["simple", "patients", "forms", "reports"] as const) pages[k]().catch(() => {}); };
    const w = window as any;
    const id = w.requestIdleCallback ? w.requestIdleCallback(run, { timeout: 3000 }) : setTimeout(run, 1500);
    return () => (w.cancelIdleCallback ? w.cancelIdleCallback(id) : clearTimeout(id));
  }, [on]);
}

function Need({ perm, children }: { perm: Permission; children: ReactNode }) {
  const { can } = useAuth();
  if (!can(perm)) return <Empty title="You don't have access to this page">Your role does not include this area. Ask the administrator if you need it. <Link to="/">Back to dashboard</Link></Empty>;
  return <>{children}</>;
}
const P = (perm: Permission, el: ReactNode) => <Need perm={perm}>{el}</Need>;
function RedirectBill() { const { id } = useParams(); return <Navigate to={`/bills/${id}`} replace />; }

function App() {
  const { me, loading } = useAuth();
  usePrefetch(!!me && !me.mustChangePassword);
  if (loading) return <div style={{ minHeight: "100dvh", display: "grid", placeItems: "center" }}><Loading label="Opening clinic workspace…" /></div>;
  if (!me) return <LoginPage />;
  if (me.mustChangePassword) return <ForcedPasswordChange />;
  return (
    <Suspense fallback={<div style={{ padding: 40 }}><Loading /></div>}>
    <Routes>
      <Route path="/print/receipt/:id" element={P("billing.view", <ReceiptPrint />)} />
      <Route path="/print/bill/:id" element={P("billing.view", <BillPrint />)} />
      <Route path="/print/prescription/:id" element={P("patients.view", <PrescriptionPrint />)} />
      <Route path="/print/case-sheet/:id" element={P("patients.view", <CaseSheetPrint />)} />
      <Route path="/print/test" element={P("print.use", <TestPrint />)} />
      <Route element={<Layout />}>
        <Route index element={<DashboardPage />} />
        <Route path="change-password" element={<ChangePasswordPage />} />
        <Route path="guide" element={<GuidePage />} />

        <Route path="patients/new" element={P("patients.write", <PatientFormPage />)} />
        <Route path="patients" element={P("patients.view", <PatientsPage />)} />
        <Route path="patients/:id" element={P("patients.view", <PatientProfilePage />)} />
        <Route path="patients/:id/edit" element={P("patients.write", <PatientFormPage />)} />
        <Route path="patient-search" element={P("patients.view", <PatientsPage mode="search" />)} />

        <Route path="prescriptions" element={P("patients.view", <PrescriptionPadPage />)} />
        <Route path="case-sheet" element={P("patients.view", <CaseSheetDeskPage />)} />

        <Route path="billing" element={P("billing.write", <SimpleBillingPage />)} />
        <Route path="bills" element={P("billing.view", <BillsPage />)} />
        <Route path="bills/:id" element={P("billing.view", <InvoiceDetailPage />)} />
        <Route path="invoices" element={<Navigate to="/bills" replace />} />
        <Route path="invoices/:id" element={<RedirectBill />} />
        <Route path="payments" element={<Navigate to="/bills?tab=payments" replace />} />

        <Route path="reports" element={<Navigate to="/reports/daily-collections" replace />} />
        <Route path="reports/:type" element={P("reports.daily", <ReportsPage />)} />

        <Route path="catalogue" element={P("settings.manage", <CataloguePage />)} />
        <Route path="doctors" element={P("settings.manage", <DoctorsPage />)} />
        <Route path="print-centre" element={P("print.use", <PrintCentrePage />)} />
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
    </Suspense>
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
