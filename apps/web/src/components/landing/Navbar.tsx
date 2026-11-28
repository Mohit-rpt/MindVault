import { useEffect, useRef, useState } from "react";
import { ArrowRight, ChevronDown, Menu, X } from "lucide-react";
import Logo from "../Logo";

const LINKS = [
  { label: "Product", href: "#product", dropdown: true },
  { label: "Features", href: "#features" },
  { label: "How it works", href: "#how-it-works" },
  { label: "About", href: "#about" },
];

export interface NavbarProps {
  onNavigateToLogin?: () => void;
  onNavigateToRegister?: () => void;
}

export default function Navbar({ onNavigateToLogin, onNavigateToRegister }: NavbarProps) {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const lastY = useRef(0);

  useEffect(() => {
    const onScroll = () => {
      const y = window.scrollY;
      setScrolled(y > 16);
      if (Math.abs(y - lastY.current) > 24 && y > 80 && open) {
        setOpen(false); // auto-close when the page clearly scrolls
      }
      lastY.current = y;
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [open]);

  useEffect(() => {
    document.body.style.overflow = open ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [open]);

  return (
    <header
      className={`fixed inset-x-0 top-0 z-50 transition-all duration-300 ${
        scrolled || open
          ? "border-b border-line bg-cream/85 shadow-[0_10px_40px_-18px_rgba(30,26,18,0.25)] backdrop-blur-md"
          : "border-b border-transparent bg-transparent"
      }`}
    >
      <div
        className={`mx-auto flex max-w-7xl items-center justify-between px-5 transition-all duration-300 sm:px-8 ${
          scrolled || open ? "py-3" : "py-5"
        }`}
      >
        <a
          href="/"
          className="flex items-center gap-2.5 cursor-pointer"
          onClick={(e) => {
            e.preventDefault();
            setOpen(false);
            window.scrollTo({ top: 0, behavior: "smooth" });
          }}
        >
          <Logo size={32} />
          <span className="text-[17px] font-semibold tracking-tight">MindVault</span>
        </a>

        <nav className="hidden items-center gap-5 lg:gap-7 md:flex">
          {LINKS.map((l) => (
            <a
              key={l.label}
              href={l.href}
              className="group flex items-center gap-1 text-[13.5px] font-medium text-ink-soft transition hover:text-ink"
            >
              {l.label}
              {l.dropdown && (
                <ChevronDown
                  size={13}
                  className="text-fog transition-transform duration-200 group-hover:translate-y-0.5"
                />
              )}
            </a>
          ))}
        </nav>

        <div className="hidden items-center gap-2.5 md:flex">
          <a
            href="/login"
            onClick={(e) => {
              e.preventDefault();
              onNavigateToLogin?.();
            }}
            className="rounded-full px-4 py-2 text-[13.5px] font-medium text-ink transition hover:bg-cream-deep cursor-pointer"
          >
            Sign in
          </a>
          <a
            href="/register"
            onClick={(e) => {
              e.preventDefault();
              onNavigateToRegister?.();
            }}
            className="group flex items-center gap-1.5 rounded-full bg-ink px-4 py-2 text-[13.5px] font-medium text-cream shadow-sm transition hover:-translate-y-0.5 hover:shadow-md cursor-pointer"
          >
            Get started
            <ArrowRight size={14} className="transition-transform group-hover:translate-x-0.5" />
          </a>
        </div>

        {/* Animated toggle button */}
        <button
          className="relative flex h-10 w-10 items-center justify-center overflow-hidden rounded-full border border-line bg-parchment text-ink transition hover:border-gold/60 md:hidden"
          onClick={() => setOpen((o) => !o)}
          aria-label={open ? "Close menu" : "Open menu"}
          aria-expanded={open}
        >
          <Menu
            size={18}
            className={`absolute transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
              open ? "rotate-45 scale-0 opacity-0" : "rotate-0 scale-100 opacity-100"
            }`}
          />
          <X
            size={18}
            className={`absolute transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
              open ? "rotate-0 scale-100 opacity-100" : "-rotate-45 scale-0 opacity-0"
            }`}
          />
        </button>
      </div>

      {/* Backdrop scrim */}
      <div
        aria-hidden="true"
        onClick={() => setOpen(false)}
        className={`fixed inset-0 top-[60px] bg-ink/25 backdrop-blur-[3px] transition-opacity duration-300 md:hidden ${
          open ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      />

      {/* Mobile panel — smooth slide, fade and staggered links */}
      <div
        className={`pointer-events-none absolute inset-x-0 top-full overflow-hidden border-b border-line bg-[#faf7ee] shadow-[0_30px_60px_-25px_rgba(30,26,18,0.4)] transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] md:hidden ${
          open ? "visible max-h-[560px] translate-y-0 opacity-100" : "invisible max-h-0 -translate-y-4 opacity-0"
        }`}
        style={{ pointerEvents: open ? "auto" : "none" }}
      >
        <nav className="px-5 pb-6 pt-2">
          {LINKS.map((l, i) => (
            <a
              key={l.label}
              href={l.href}
              onClick={() => setOpen(false)}
              style={{
                transitionDelay: open ? `${90 + i * 65}ms` : "0ms",
              }}
              className={`group flex items-center justify-between border-b border-line/60 py-3.5 text-[15px] font-medium text-ink-soft transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] hover:text-ink ${
                open ? "translate-y-0 opacity-100" : "translate-y-3 opacity-0"
              }`}
            >
              <span className="flex items-center gap-3">
                <span className="h-1.5 w-1.5 rounded-full bg-gold opacity-0 transition-all duration-300 group-hover:opacity-100" />
                {l.label}
              </span>
              <ArrowRight
                size={14}
                className={`text-fog transition-all duration-300 ${open ? "translate-x-0" : "-translate-x-2"} group-hover:translate-x-1 group-hover:text-ink`}
              />
            </a>
          ))}

          <div
            style={{ transitionDelay: open ? "350ms" : "0ms" }}
            className={`mt-4 flex gap-2.5 transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
              open ? "translate-y-0 opacity-100" : "translate-y-3 opacity-0"
            }`}
          >
            <a
              href="/login"
              onClick={(e) => {
                e.preventDefault();
                setOpen(false);
                onNavigateToLogin?.();
              }}
              className="flex-1 rounded-full border border-line bg-parchment px-4 py-3 text-center text-[13.5px] font-medium transition hover:border-gold/60 cursor-pointer"
            >
              Sign in
            </a>
            <a
              href="/register"
              onClick={(e) => {
                e.preventDefault();
                setOpen(false);
                onNavigateToRegister?.();
              }}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-full bg-ink px-4 py-3 text-[13.5px] font-medium text-cream shadow-sm transition active:scale-[0.98] cursor-pointer"
            >
              Get started <ArrowRight size={14} />
            </a>
          </div>
        </nav>
      </div>
    </header>
  );
}
