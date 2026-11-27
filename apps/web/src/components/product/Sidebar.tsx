import {
  FolderOpen,
  LogOut,
  Network,
  Search,
  Settings,
  Sparkles,
  SquarePen,
} from "lucide-react";
import Logo from "../Logo";

export default function Sidebar({
  mode,
  userName,
  onNewChat,
  onOpenGraph,
}: {
  mode: "demo" | "live";
  userName?: string;
  onNewChat: () => void;
  onOpenGraph: () => void;
}) {
  const logout = async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch (e) {
      console.error("Logout failed:", e);
    }
    window.location.href = "/";
  };

  const navItem =
    "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] font-medium text-ink-soft transition hover:bg-cream-deep hover:text-ink";

  return (
    <aside className="hidden w-52 shrink-0 flex-col border-r border-line bg-[#faf6ec] p-4 sm:flex lg:w-56">
      <div className="flex items-center gap-2.5 px-1">
        <Logo size={30} />
        <span className="text-[15px] font-semibold tracking-tight">MindVault</span>
      </div>

      <button
        onClick={onNewChat}
        className="mt-5 flex items-center gap-2 rounded-lg bg-ink px-3 py-2.5 text-[13px] font-medium text-cream shadow-sm transition hover:-translate-y-px hover:bg-black hover:shadow-md"
      >
        <SquarePen size={14} /> New Chat
      </button>

      <nav className="mt-4 space-y-1">
        <button className={navItem}>
          <Search size={15} className="text-fog" /> Search
        </button>
        <button className={navItem} onClick={onOpenGraph}>
          <Network size={15} className="text-fog" /> Knowledge Graph
        </button>
        <button className={navItem}>
          <FolderOpen size={15} className="text-fog" /> Workspace
        </button>
        <button className={navItem}>
          <Settings size={15} className="text-fog" /> Settings
        </button>
      </nav>

      <div className="mt-auto">
        <div className="rounded-xl border border-line bg-parchment p-3">
          <div className="flex items-center gap-1.5">
            <Sparkles size={13} className="text-gold" />
            <p className="text-[12.5px] font-semibold">Your knowledge.</p>
          </div>
          <p className="mt-0.5 text-[11px] text-fog">Always with you.</p>
          {mode === "live" && userName ? (
            <div className="mt-2.5 flex items-center gap-2 border-t border-line pt-2.5">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-gold-soft text-[10px] font-bold text-ink">
                {userName.trim().charAt(0).toUpperCase()}
              </span>
              <span className="min-w-0 flex-1 truncate text-[12px] font-medium">{userName}</span>
              <button
                onClick={logout}
                title="Sign out"
                className="rounded-md p-1 text-fog transition hover:bg-cream-deep hover:text-ink"
              >
                <LogOut size={13} />
              </button>
            </div>
          ) : (
            <span className="mt-2.5 inline-block rounded-full bg-cream-deep px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-ink-soft">
              Demo workspace
            </span>
          )}
        </div>
      </div>
    </aside>
  );
}
