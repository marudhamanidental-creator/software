import {
  Activity, Archive, BookOpen, Briefcase, CalendarDays, ChartColumn, ClipboardList, Clock, Cloud, CreditCard, Database, FileText, FolderOpen, HardDrive, HeartPulse,
  History, Image, KeyRound, LayoutDashboard, ListChecks, LogOut, Menu, Microscope, PanelLeft, Pill, Printer, Receipt, ReceiptText, RefreshCw, RotateCcw, Search, Send,
  Settings, Shield, Smile, Stethoscope, Tag, TriangleAlert, UserCog, UserPlus, Users, Wallet, Coins, FileSpreadsheet, ScrollText, CircleDollarSign,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { ROLE_LABELS, type Permission } from "../../../shared/domain";
import { useAuth } from "../lib/app";
import { useApi, useMediaQuery } from "../lib/hooks";
import { initials } from "../lib/format";

interface NavItem { to: string; label: string; icon: ReactNode; perm: Permission; end?: boolean }
export const NAV: { title: string; items: NavItem[] }[] = [
  { title: "Workspace", items: [
    { to: "/", label: "Dashboard", icon: <LayoutDashboard />, perm: "dashboard.view", end: true },
    { to: "/appointments", label: "Appointments", icon: <CalendarDays />, perm: "appointments.view" },
    { to: "/schedule", label: "Daily Schedule", icon: <Clock />, perm: "appointments.view" },
  ] },
  { title: "Patient Management", items: [
    { to: "/patients/new", label: "Register Patient", icon: <UserPlus />, perm: "patients.write" },
    { to: "/patients", label: "All Patients", icon: <Users />, perm: "patients.view", end: true },
    { to: "/case-files", label: "Patient Case Files", icon: <FolderOpen />, perm: "patients.view" },
    { to: "/patient-search", label: "Patient Search", icon: <Search />, perm: "patients.view" },
  ] },
  { title: "Clinical Management", items: [
    { to: "/case-sheets", label: "Dental Case Sheets", icon: <ClipboardList />, perm: "clinical.view" },
    { to: "/medical-history", label: "Medical History", icon: <HeartPulse />, perm: "clinical.view" },
    { to: "/dental-history", label: "Dental History", icon: <History />, perm: "clinical.view" },
    { to: "/dental-charts", label: "Interactive Dental Chart", icon: <Smile />, perm: "clinical.view" },
    { to: "/consultations", label: "Doctor Consultations", icon: <Stethoscope />, perm: "clinical.view" },
    { to: "/diagnosis", label: "Diagnosis", icon: <Microscope />, perm: "clinical.view" },
    { to: "/treatment-plans", label: "Treatment Plans", icon: <ListChecks />, perm: "clinical.view" },
    { to: "/treatment-history", label: "Treatment History", icon: <Activity />, perm: "clinical.view" },
    { to: "/prescriptions", label: "Prescriptions", icon: <Pill />, perm: "clinical.view" },
    { to: "/referrals", label: "Referrals", icon: <Send />, perm: "clinical.view" },
    { to: "/attachments", label: "X-rays & Attachments", icon: <Image />, perm: "clinical.view" },
  ] },
  { title: "Financial Management", items: [
    { to: "/billing", label: "Billing", icon: <Receipt />, perm: "billing.write" },
    { to: "/invoices", label: "Invoices", icon: <ReceiptText />, perm: "billing.view" },
    { to: "/payments", label: "Payments", icon: <CreditCard />, perm: "billing.view" },
    { to: "/outstanding", label: "Outstanding Dues", icon: <TriangleAlert />, perm: "billing.view" },
    { to: "/refunds", label: "Refunds & Credit Notes", icon: <RotateCcw />, perm: "billing.view" },
    { to: "/expenses", label: "Expenses", icon: <Wallet />, perm: "expenses.view" },
  ] },
  { title: "Operations", items: [
    { to: "/doctors", label: "Doctors", icon: <Stethoscope />, perm: "dashboard.view" },
    { to: "/staff", label: "Staff", icon: <Briefcase />, perm: "staff.view" },
    { to: "/catalogue", label: "Treatment Catalogue", icon: <Tag />, perm: "dashboard.view" },
    { to: "/print-centre", label: "Print Centre", icon: <Printer />, perm: "print.use" },
  ] },
  { title: "Reports", items: [
    { to: "/reports/daily-collections", label: "Daily Collections", icon: <Coins />, perm: "reports.daily" },
    { to: "/reports/monthly-collections", label: "Monthly Collections", icon: <ChartColumn />, perm: "reports.view" },
    { to: "/reports/doctor-wise", label: "Doctor-wise Reports", icon: <UserCog />, perm: "reports.view" },
    { to: "/reports/treatment-wise", label: "Treatment-wise Reports", icon: <FileSpreadsheet />, perm: "reports.view" },
    { to: "/reports/outstanding", label: "Outstanding Payments", icon: <ScrollText />, perm: "reports.view" },
    { to: "/reports/financial", label: "Financial Reports", icon: <CircleDollarSign />, perm: "reports.view" },
  ] },
  { title: "System", items: [
    { to: "/backups", label: "Cloud Backup", icon: <Cloud />, perm: "backup.manage" },
    { to: "/sync", label: "Synchronization Status", icon: <RefreshCw />, perm: "storage.view" },
    { to: "/storage", label: "Storage Management", icon: <HardDrive />, perm: "storage.view" },
    { to: "/audit", label: "Audit Logs", icon: <Shield />, perm: "audit.view" },
    { to: "/users", label: "User Management", icon: <KeyRound />, perm: "users.manage" },
    { to: "/settings", label: "Settings", icon: <Settings />, perm: "settings.manage" },
  ] },
];
void Database; void Archive; void BookOpen; void FileText;

function BrandMark() {
  return (
    <svg viewBox="0 0 40 40" className="brand-mark" aria-hidden>
      <circle cx="20" cy="20" r="19" fill="#F7F5F0" />
      <path d="M13.5 13.2c2.2-1.6 4.4-1 6.5 0 2.1-1 4.3-1.6 6.5 0 2.3 1.8 2 5.4.9 8.3-.7 1.9-1.1 4.4-1.6 6.7-.3 1.4-1.9 1.5-2.3.1l-1.6-5.1c-.4-1.3-2.3-1.3-2.7 0l-1.6 5.1c-.4 1.4-2 1.3-2.3-.1-.5-2.3-.9-4.8-1.6-6.7-1.1-2.9-1.4-6.5.8-8.3Z" fill="none" stroke="#183448" strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
  );
}

export function Layout() {
  const { me, clinic, can, logout, env } = useAuth();
  const tablet = useMediaQuery("(max-width: 1199px)");
  const mobile = useMediaQuery("(max-width: 767px)");
  const [collapsed, setCollapsed] = useState<boolean>(() => { try { return localStorage.getItem("nav-collapsed") === "1"; } catch { return false; } });
  const [drawer, setDrawer] = useState(false);
  const [menu, setMenu] = useState(false);
  const [search, setSearch] = useState("");
  const nav = useNavigate();
  const loc = useLocation();
  const menuRef = useRef<HTMLDivElement>(null);
  const dash = useApi<any>(me?.role === "admin" ? "/api/dashboard" : null, [loc.pathname === "/"]);

  useEffect(() => { setDrawer(false); setMenu(false); }, [loc.pathname]);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenu(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);
  const isCollapsed = tablet && !mobile && collapsed;
  const toggle = () => {
    if (mobile) setDrawer((d) => !d);
    else { const n = !collapsed; setCollapsed(n); try { localStorage.setItem("nav-collapsed", n ? "1" : "0"); } catch { /* ignore */ } }
  };
  const storage = dash.data?.storage;

  return (
    <div className="app">
      <aside className={`sidebar ${isCollapsed ? "collapsed" : ""} ${drawer ? "open" : ""}`} aria-label="Main navigation">
        <div className="sidebar-brand">
          <BrandMark />
          <div className="brand-text"><b>{clinic.shortName || "Marudhamani Dental"}</b><span>Clinic Management</span></div>
        </div>
        <nav className="nav">
          {NAV.map((s) => {
            const items = s.items.filter((i) => can(i.perm));
            if (!items.length) return null;
            return (
              <div className="nav-section" key={s.title}>
                <div className="nav-section-title">{s.title}</div>
                {items.map((i) => <NavLink key={i.to} to={i.to} end={i.end} title={isCollapsed ? i.label : undefined}>{i.icon}<span>{i.label}</span></NavLink>)}
              </div>
            );
          })}
        </nav>
        <div className="sidebar-foot">{env === "production" ? "Secure session" : `Environment: ${env || "…"}`}</div>
      </aside>
      {drawer && <div className="scrim" onClick={() => setDrawer(false)} />}
      <div className={`main ${isCollapsed ? "collapsed" : ""}`}>
        {storage && storage.level >= 3 && (
          <div className="banner danger" role="alert"><TriangleAlert size={16} /> Storage is at {storage.usedPct.toFixed(1)}% of the budget. Uploads will stop at 100%. <a href="/storage" onClick={(e) => { e.preventDefault(); nav("/storage"); }}>Review storage</a></div>
        )}
        <header className="topbar">
          <button className="icon-btn" aria-label={mobile ? "Open menu" : "Toggle sidebar"} onClick={toggle} style={{ display: !tablet ? "none" : undefined }}>{mobile ? <Menu /> : <PanelLeft />}</button>
          {can("patients.view") ? (
            <form className="topbar-search" role="search" onSubmit={(e) => { e.preventDefault(); if (search.trim()) nav(`/patient-search?q=${encodeURIComponent(search.trim())}`); setSearch(""); }}>
              <Search />
              <input aria-label="Search patients" placeholder={mobile ? "Search patients" : "Search patient by name, ID or mobile…"} value={search} onChange={(e) => setSearch(e.target.value)} />
            </form>
          ) : <div className="topbar-spacer" />}
          <div className="dropdown" ref={menuRef}>
            <button className="user-chip" onClick={() => setMenu((m) => !m)} aria-haspopup="menu" aria-expanded={menu}>
              <span className="avatar">{initials(me?.fullName ?? "")}</span>
              <span className="meta"><b className="truncate">{me?.fullName}</b><span>{me ? ROLE_LABELS[me.role] : ""}</span></span>
            </button>
            {menu && (
              <div className="menu" role="menu">
                <div className="small muted" style={{ padding: "6px 10px" }}>Signed in as <b>{me?.username}</b></div>
                <button role="menuitem" onClick={() => nav("/change-password")}><KeyRound />Change password</button>
                <button role="menuitem" onClick={() => logout()}><LogOut />Sign out</button>
              </div>
            )}
          </div>
        </header>
        <main className="content" id="main"><Outlet /></main>
      </div>
    </div>
  );
}
