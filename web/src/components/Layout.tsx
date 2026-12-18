import { BookOpen, Smartphone, WifiOff, ChartColumn, ClipboardList, Cloud, HardDrive, KeyRound, LayoutDashboard, LogOut, Menu, PanelLeft, Pill, Printer, Receipt, ReceiptText, Search, Settings, Shield, Stethoscope, Tag, TriangleAlert, UserPlus, Users } from "lucide-react";
import { Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { Loading, Modal } from "./ui";
import { useInstall, useOnline } from "../lib/pwa";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { ROLE_LABELS, type Permission } from "../../../shared/domain";
import { useAuth } from "../lib/app";
import { useApi, useMediaQuery } from "../lib/hooks";
import { initials } from "../lib/format";

interface NavItem { to: string; label: string; icon: ReactNode; perm?: Permission; end?: boolean }
export const NAV: { title: string; items: NavItem[] }[] = [
  { title: "Workspace", items: [
    { to: "/", label: "Dashboard", icon: <LayoutDashboard />, perm: "dashboard.view", end: true },
  ] },
  { title: "Patients", items: [
    { to: "/patients/new", label: "New Patient", icon: <UserPlus />, perm: "patients.write" },
    { to: "/patients", label: "All Patients", icon: <Users />, perm: "patients.view", end: true },
  ] },
  { title: "Doctor", items: [
    { to: "/prescriptions", label: "Prescription", icon: <Pill />, perm: "patients.view" },
    { to: "/case-sheet", label: "Case Sheet", icon: <ClipboardList />, perm: "patients.view" },
  ] },
  { title: "Billing", items: [
    { to: "/billing", label: "Billing", icon: <Receipt />, perm: "billing.write" },
    { to: "/bills", label: "Bills & Payments", icon: <ReceiptText />, perm: "billing.view" },
  ] },
  { title: "Reports", items: [
    { to: "/reports", label: "Reports", icon: <ChartColumn />, perm: "reports.daily" },
  ] },
  { title: "Admin", items: [
    { to: "/catalogue", label: "Treatment Price List", icon: <Tag />, perm: "settings.manage" },
    { to: "/doctors", label: "Doctors", icon: <Stethoscope />, perm: "settings.manage" },
    { to: "/print-centre", label: "Print Centre", icon: <Printer />, perm: "print.use" },
    { to: "/users", label: "Users", icon: <KeyRound />, perm: "users.manage" },
    { to: "/backups", label: "Cloud Backup", icon: <Cloud />, perm: "backup.manage" },
    { to: "/storage", label: "Storage", icon: <HardDrive />, perm: "storage.view" },
    { to: "/audit", label: "Audit Logs", icon: <Shield />, perm: "audit.view" },
    { to: "/settings", label: "Settings", icon: <Settings />, perm: "settings.manage" },
  ] },
  { title: "Help", items: [
    { to: "/guide", label: "User Guide", icon: <BookOpen /> },
  ] },
];

function BrandMark() {
  return <span className="brand-mark" aria-hidden><img src="/brand/emblem.png" alt="" /></span>;
}

export function Layout() {
  const { me, clinic, can, logout, env } = useAuth();
  const tablet = useMediaQuery("(max-width: 1199px)");
  const mobile = useMediaQuery("(max-width: 767px)");
  const [collapsed, setCollapsed] = useState<boolean>(() => { try { return localStorage.getItem("nav-collapsed") === "1"; } catch { return false; } });
  const [drawer, setDrawer] = useState(false);
  const [menu, setMenu] = useState(false);
  const inst = useInstall();
  const online = useOnline();
  const [iosHelp, setIosHelp] = useState(false);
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
            const items = s.items.filter((i) => !i.perm || can(i.perm));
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
              <input aria-label="Search patients" type="search" enterKeyHint="search" data-enter-hint-fixed autoComplete="off" placeholder={mobile ? "Search patients" : "Search patient by name, ID or mobile…"} value={search} onChange={(e) => setSearch(e.target.value)} />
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
                {inst.kind && <button role="menuitem" onClick={() => { setMenu(false); if (inst.kind === "native") inst.install(); else setIosHelp(true); }}><Smartphone />Install app on this device</button>}
                <button role="menuitem" onClick={() => nav("/change-password")}><KeyRound />Change password</button>
                <button role="menuitem" onClick={() => logout()}><LogOut />Sign out</button>
              </div>
            )}
          </div>
        </header>
        {!online && <div className="offline-bar" role="status"><WifiOff />No internet connection. You can look at this screen, but nothing can be saved or printed until the connection is back.</div>}
        <main className="content" id="main"><Suspense fallback={<Loading />}><Outlet /></Suspense></main>
      </div>
      <Modal open={iosHelp} onClose={() => setIosHelp(false)} title="Install on iPhone / iPad">
        <ol className="guide-steps">
          <li>Open this site in <b>Safari</b>.</li>
          <li>Tap the <b>Share</b> button (square with an arrow).</li>
          <li>Tap <b>Add to Home Screen</b>, then <b>Add</b>.</li>
          <li>Open <b>Marudhamani</b> from the home screen. It opens full screen like an app.</li>
        </ol>
      </Modal>
    </div>
  );
}
