import { useEffect, useRef, useState, type DragEvent } from "react";
import {
  ArrowRight,
  Check,
  MessagesSquare,
  Sparkles,
  TrendingUp,
  Upload,
  X,
} from "lucide-react";
import Reveal from "../Reveal";

const PIPELINE = [
  { label: "Document", status: "Receiving document…" },
  { label: "Extract", status: "Extracting text & structure…" },
  { label: "Index", status: "Embedding chunks & vectors…" },
  { label: "Ready to ask", status: "Connecting knowledge graph…" },
];

const SAMPLES = [
  { name: "Research Paper.pdf", size: "1.8 MB", ext: "PDF", tone: "#c2452d", chunks: 48, vectors: "3,482" },
  { name: "Technical Notes.md", size: "420 KB", ext: "MD", tone: "#5c6b4f", chunks: 32, vectors: "2,210" },
  { name: "Product Spec.docx", size: "960 KB", ext: "DOC", tone: "#2f6fb2", chunks: 24, vectors: "1,687" },
];

type SimFile = {
  name: string;
  size: string;
  ext: string;
  tone: string;
  chunks: number;
  vectors: string;
};

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getFileMeta(name: string): { ext: string; tone: string } {
  const raw = name.split(".").pop()?.toUpperCase() ?? "DOC";
  const ext = raw.length <= 4 ? raw : "DOC";
  const toneMap: Record<string, string> = {
    PDF: "#c2452d",
    DOC: "#2f6fb2",
    DOCX: "#2f6fb2",
    MD: "#5c6b4f",
    TXT: "#8b8271",
  };
  return { ext: ext === "DOCX" ? "DOC" : ext, tone: toneMap[ext] ?? "#b3872c" };
}

function UploadSim() {
  const [file, setFile] = useState<SimFile | null>(null);
  const [stage, setStage] = useState(-1); // -1 idle, 0..3 in progress, 4 done
  const [dragActive, setDragActive] = useState(false);
  const timers = useRef<number[]>([]);

  useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), []);

  const start = (f: SimFile) => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
    setFile(f);
    setStage(0);
    PIPELINE.forEach((_, i) => {
      timers.current.push(window.setTimeout(() => setStage(i + 1), 800 * (i + 1)));
    });
  };

  const reset = () => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
    setFile(null);
    setStage(-1);
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    const f = e.dataTransfer.files?.[0];
    if (f) {
      const meta = getFileMeta(f.name);
      start({
        name: f.name,
        size: formatSize(f.size),
        ext: meta.ext,
        tone: meta.tone,
        chunks: 36,
        vectors: "2,640",
      });
    }
  };

  const done = stage >= PIPELINE.length;
  const statusText = done
    ? "Indexed · ready to ask"
    : PIPELINE[Math.max(0, stage)]?.status ?? "Queued for indexing";
  const railPct =
    stage <= 0
      ? 0
      : (Math.min(stage, PIPELINE.length - 1) / (PIPELINE.length - 1)) * 75;

  return (
    <div className="flex h-full flex-col justify-between overflow-hidden rounded-3xl border border-line bg-parchment p-6 shadow-sm sm:p-7">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-gold">
            Try the pipeline
          </p>
          <p className="mt-1 text-[13px] text-ink-soft">
            Drop any file or test a sample document to watch MindVault index it.
          </p>
        </div>
        {!file && (
          <div className="flex flex-wrap gap-1.5">
            {SAMPLES.map((s) => (
              <button
                key={s.name}
                type="button"
                onClick={() => start(s)}
                className="rounded-full border border-line bg-cream/70 px-2.5 py-1 text-[11px] font-medium text-ink-soft transition hover:border-gold hover:bg-gold-soft/30 hover:text-ink"
              >
                {s.name}
              </button>
            ))}
          </div>
        )}
      </div>

      {!file && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={onDrop}
          onClick={() => start(SAMPLES[0])}
          className={`mt-5 flex flex-1 cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-5 py-8 text-center transition ${
            dragActive
              ? "border-gold bg-gold-soft/30"
              : "border-line bg-cream/55 hover:border-gold/70 hover:bg-gold-soft/20"
          }`}
        >
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-ink text-cream shadow-sm">
            <Upload size={17} />
          </span>
          <p className="mt-3.5 text-[13.5px] font-semibold text-ink">
            Drag a document here — or click to simulate indexing
          </p>
          <p className="mt-1 text-[12px] text-fog">
            PDF, DOCX, MD, TXT or URL · automatically chunked & cited
          </p>
        </div>
      )}

      {file && (
        <div className="mt-5 flex flex-1 flex-col justify-between">
          <div>
            <div className="flex items-center gap-3 rounded-2xl border border-line bg-cream/70 px-3.5 py-3">
              <span
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[8.5px] font-bold text-white"
                style={{ background: file.tone }}
              >
                {file.ext}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-semibold text-ink">{file.name}</p>
                <p className="truncate text-[11px] text-fog">
                  {file.size} · {statusText}
                </p>
              </div>
              {!done && (
                <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-line border-t-gold" />
              )}
              <button
                onClick={reset}
                className="shrink-0 rounded-md p-1 text-fog transition hover:bg-cream-deep hover:text-ink"
                title="Reset"
                aria-label="Reset pipeline"
              >
                <X size={14} />
              </button>
            </div>

            <div className="relative mt-6 px-1">
              <div className="absolute left-[12.5%] right-[12.5%] top-[11px] h-[2px] rounded-full bg-line" />
              <div
                className="absolute left-[12.5%] top-[11px] h-[2px] rounded-full bg-gold transition-all duration-700 ease-out"
                style={{ width: `${railPct}%` }}
              />

              <div className="relative grid grid-cols-4 gap-2">
                {PIPELINE.map((step, i) => {
                  const isDone = i < stage || done;
                  const isActive = !done && i === stage;
                  return (
                    <div
                      key={step.label}
                      className="flex min-w-0 flex-col items-center text-center"
                    >
                      <span
                        className={`flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-semibold transition-all duration-300 ${
                          isDone
                            ? "bg-ink text-cream shadow-xs"
                            : isActive
                              ? "bg-gold-soft text-ink ring-4 ring-gold/25"
                              : "border border-line bg-parchment text-fog"
                        }`}
                      >
                        {isDone ? (
                          <Check size={11} strokeWidth={2.5} />
                        ) : isActive ? (
                          <span className="h-2 w-2 animate-pulse rounded-full bg-gold" />
                        ) : (
                          i + 1
                        )}
                      </span>
                      <span
                        className={`mt-2 block w-full px-0.5 text-[11px] leading-tight transition-colors duration-300 ${
                          isDone || isActive
                            ? "font-semibold text-ink"
                            : "font-medium text-fog"
                        }`}
                      >
                        {step.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {done ? (
            <div className="mt-5 animate-[fadeUp_0.4s_ease_both] rounded-2xl border border-gold/40 bg-gold-soft/30 p-3.5 sm:flex sm:items-center sm:justify-between sm:gap-3">
              <p className="flex items-start gap-2 text-[12.5px] font-semibold leading-snug text-ink">
                <Check size={14} className="mt-0.5 shrink-0 text-gold" />
                <span>
                  Ready to ask — {file.chunks} chunks · {file.vectors} vectors indexed
                </span>
              </p>
              <div className="mt-3 flex shrink-0 flex-wrap gap-2 sm:mt-0">
                <a
                  href="#product"
                  className="rounded-full bg-ink px-3.5 py-1.5 text-[11.5px] font-semibold text-cream transition hover:-translate-y-px hover:shadow cursor-pointer"
                >
                  Ask a question
                </a>
                <button
                  onClick={reset}
                  className="rounded-full border border-line bg-parchment px-3.5 py-1.5 text-[11.5px] font-semibold text-ink-soft transition hover:border-gold hover:text-ink"
                >
                  Reset
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-5 h-[52px]" aria-hidden="true" />
          )}
        </div>
      )}
    </div>
  );
}

const STEPS = [
  { n: "1", icon: Upload, title: "Add Knowledge", desc: "Upload documents, links or notes." },
  { n: "2", icon: MessagesSquare, title: "Ask Questions", desc: "Get accurate, grounded answers." },
  { n: "3", icon: TrendingUp, title: "Explore & Discover", desc: "Find connections with interactive tools." },
];

export interface HowItWorksProps {
  onGetStarted?: () => void;
  onSignIn?: () => void;
}

export function HowItWorks({ onGetStarted, onSignIn }: HowItWorksProps = {}) {
  return (
    <section
      id="how-it-works"
      className="relative scroll-mt-24 overflow-hidden rounded-t-[2.5rem] border-t border-line bg-cream-deep/50 px-5 py-20 sm:px-8 sm:py-24"
    >
      <div className="pointer-events-none absolute -bottom-40 right-[-10%] h-[420px] w-[420px] rounded-full bg-gold-soft/40 blur-3xl" />

      <div className="relative mx-auto max-w-7xl">
        {/* Top structured row: Editorial title left + Horizontal 3-step progression right */}
        <div className="grid items-start gap-8 lg:grid-cols-12 lg:items-end lg:gap-10">
          <div className="lg:col-span-4">
            <Reveal>
              <p className="text-[11px] font-semibold uppercase tracking-[0.24em] text-gold">
                How it works
              </p>
              <h2 className="mt-3 font-display text-[clamp(2rem,3.6vw,2.9rem)] leading-[1.06] text-ink">
                From knowledge to understanding in 3 simple steps.
              </h2>
            </Reveal>
          </div>

          <div className="lg:col-span-8">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              {STEPS.map((s, i) => (
                <Reveal key={s.n} delay={i * 90} className="h-full">
                  <div className="group relative flex h-full flex-col rounded-2xl border border-line bg-parchment/90 p-5 transition-all duration-300 hover:-translate-y-1 hover:border-gold/50 hover:shadow-[0_18px_40px_-22px_rgba(30,26,18,0.28)]">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2.5">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-ink text-[12px] font-semibold text-cream">
                          {s.n}
                        </span>
                        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-cream-deep/70 text-gold transition-colors group-hover:bg-gold-soft">
                          <s.icon size={15} />
                        </span>
                      </div>
                      {i < STEPS.length - 1 && (
                        <ArrowRight
                          size={14}
                          className="hidden text-fog/70 transition-transform group-hover:translate-x-0.5 sm:block"
                        />
                      )}
                    </div>
                    <h3 className="mt-4 text-[15px] font-semibold text-ink">{s.title}</h3>
                    <p className="mt-1 text-[13px] leading-relaxed text-fog">{s.desc}</p>
                  </div>
                </Reveal>
              ))}
            </div>
          </div>
        </div>

        {/* Bottom balanced 2-column Bento: Wide Pipeline Simulator + Equal-Height Dark CTA */}
        <div className="mt-8 grid items-stretch gap-6 lg:grid-cols-12">
          <Reveal delay={140} className="lg:col-span-7">
            <UploadSim />
          </Reveal>

          <Reveal delay={220} className="lg:col-span-5">
            <div className="relative flex h-full flex-col justify-between overflow-hidden rounded-3xl bg-ink p-7 text-cream shadow-[0_30px_60px_-20px_rgba(30,26,18,0.5)] sm:p-9">
              <div className="pointer-events-none absolute -right-12 -top-12 h-48 w-48 rounded-full bg-gold/25 blur-3xl" />
              <div className="pointer-events-none absolute -bottom-16 -right-16 h-56 w-56 rounded-full border border-cream/10" />
              <div className="pointer-events-none absolute -bottom-8 -right-8 h-36 w-36 rounded-full border border-gold/20" />

              <div className="relative">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-cream/15 bg-cream/5 px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.18em] text-gold-soft">
                    Personal workspace
                  </span>
                  <Sparkles size={18} className="text-gold" />
                </div>

                <h3 className="mt-5 max-w-sm font-display text-[clamp(1.75rem,2.7vw,2.25rem)] leading-[1.12] text-cream">
                  Ready to build your personal knowledge workspace?
                </h3>
                <p className="mt-3 max-w-sm text-[13.5px] leading-relaxed text-cream/70">
                  Upload your documents, ask grounded questions with citations, and explore every
                  connection visually.
                </p>
              </div>

              <div className="relative mt-7 flex flex-wrap items-center gap-3">
                <a
                  href="/register"
                  onClick={(e) => {
                    e.preventDefault();
                    onGetStarted?.();
                  }}
                  className="group inline-flex items-center gap-2 rounded-full bg-cream px-5 py-2.5 text-[13.5px] font-semibold text-ink transition hover:-translate-y-0.5 hover:shadow-lg cursor-pointer"
                >
                  Get started
                  <ArrowRight size={15} className="transition-transform group-hover:translate-x-0.5" />
                </a>
                <a
                  href="/login"
                  onClick={(e) => {
                    e.preventDefault();
                    onSignIn?.();
                  }}
                  className="inline-flex items-center rounded-full border border-cream/20 px-4 py-2.5 text-[13px] font-medium text-cream/85 transition hover:border-cream/40 hover:text-cream cursor-pointer"
                >
                  Sign in
                </a>
              </div>
            </div>
          </Reveal>
        </div>
      </div>
    </section>
  );
}

export default HowItWorks;
