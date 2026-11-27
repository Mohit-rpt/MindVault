"use client";

import { useState } from "react";
import { ChevronRight, Search } from "lucide-react";
import { demoSources, sourceTypeColor } from "../../lib/demo";

export default function SourcesView({ highlight }: { highlight: string | null }) {
  const [query, setQuery] = useState("");

  const filtered = demoSources.filter((s) =>
    s.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const totalChunks = demoSources.reduce((s, d) => s + d.chunks, 0);
  const totalVectors = demoSources.reduce((s, d) => s + d.vectors, 0);

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3.5 sm:px-6">
        <div>
          <h3 className="text-[14px] font-semibold">Sources</h3>
          <p className="text-[11px] text-fog">
            {demoSources.length} documents · {totalChunks} chunks · {totalVectors.toLocaleString()}{" "}
            vectors indexed
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2 rounded-full border border-line bg-white px-3 py-1.5">
          <Search size={13} className="text-fog" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter sources…"
            className="w-36 bg-transparent text-[12px] outline-none placeholder:text-fog/70 sm:w-44"
          />
        </div>
      </div>

      <div className="scroll-slim min-h-0 flex-1 divide-y divide-line overflow-y-auto">
        {filtered.map((s) => (
          <div
            key={s.name}
            className={`flex items-center gap-3 px-4 py-3.5 transition sm:px-6 hover:bg-cream ${
              highlight === s.name ? "bg-gold-soft/30 ring-1 ring-inset ring-gold/50" : ""
            }`}
          >
            <span
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[8.5px] font-bold tracking-wide text-white"
              style={{ background: sourceTypeColor[s.type] }}
            >
              {s.type}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-medium text-ink">{s.name}</p>
              <p className="mt-0.5 text-[11px] text-fog">
                {s.chunks} chunks · {s.vectors.toLocaleString()} vectors · updated {s.updated}
              </p>
            </div>
            <span className="flex items-center gap-1.5 text-[11px] font-medium">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  s.status === "Indexed" ? "bg-emerald-500" : "animate-pulse bg-amber-500"
                }`}
              />
              <span className={s.status === "Indexed" ? "text-ink-soft" : "text-fog"}>
                {s.status}
              </span>
            </span>
            <ChevronRight size={14} className="text-fog" />
          </div>
        ))}
        {filtered.length === 0 && (
          <p className="px-6 py-10 text-center text-[13px] text-fog">
            No sources match “{query}”.
          </p>
        )}
      </div>
    </div>
  );
}
