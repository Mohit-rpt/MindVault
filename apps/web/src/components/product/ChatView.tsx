"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { FileText, Send } from "lucide-react";
import Logo from "../Logo";
import { demoQuestions, fallbackAnswer, type DemoAnswer, type DemoQuestion } from "../../lib/demo";

type Message = {
  id: number;
  role: "user" | "assistant";
  question: string;
  answer?: DemoAnswer;
};

type Stream = {
  id: number;
  question: string;
  answer: DemoAnswer;
  lines: number;
};

function matchQuestion(input: string): DemoQuestion | null {
  const text = input.toLowerCase();
  let best: DemoQuestion | null = null;
  let bestScore = 0;
  for (const q of demoQuestions) {
    const score = q.keywords.reduce((s, k) => s + (text.includes(k) ? 1 : 0), 0);
    if (score > bestScore) {
      bestScore = score;
      best = q;
    }
  }
  return best;
}

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[80%] rounded-2xl rounded-br-sm bg-cream-deep px-4 py-2.5 text-[13px] leading-relaxed text-ink">
        {text}
      </div>
    </div>
  );
}

function Dots() {
  return (
    <div className="flex items-center gap-1 py-1.5">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="h-1.5 w-1.5 animate-bounce-dot rounded-full bg-fog"
          style={{ animationDelay: `${i * 0.15}s` }}
        />
      ))}
    </div>
  );
}

function AssistantBubble({
  answer,
  linesShown,
  done,
  onCite,
}: {
  answer: DemoAnswer;
  linesShown: number;
  done: boolean;
  onCite: (source: string) => void;
}) {
  const showCitations = linesShown >= answer.lines.length;
  return (
    <div className="flex gap-3">
      <Logo size={30} />
      <div className="max-w-[85%] rounded-2xl rounded-tl-sm border border-line bg-white px-4 py-3 shadow-sm">
        {linesShown === 0 ? (
          <Dots />
        ) : (
          <div className="space-y-2 text-[13.5px] leading-relaxed text-ink-soft">
            {answer.lines.slice(0, linesShown).map((line, i) => (
              <p key={i} className="animate-[fadeUp_0.4s_ease_both]">
                {line}
              </p>
            ))}
            {!done && (
              <span className="ml-0.5 inline-block h-3.5 w-[7px] animate-blink bg-gold align-middle" />
            )}
          </div>
        )}
        {showCitations && (
          <div className="mt-3 border-t border-line pt-2.5">
            <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-fog">
              Sources
            </p>
            <div className="flex flex-wrap gap-1.5">
              {answer.citations.map((c) => (
                <button
                  key={c}
                  onClick={() => onCite(c)}
                  title="View in Sources"
                  className="flex items-center gap-1.5 rounded-full border border-line bg-cream px-2.5 py-1 text-[11px] font-medium text-ink-soft transition hover:-translate-y-px hover:border-gold hover:bg-gold-soft/40 hover:text-ink"
                >
                  <FileText size={11} className="text-gold" />
                  {c}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function ChatView({
  onCite,
  onFocusNode,
}: {
  onCite: (source: string) => void;
  onFocusNode?: (nodeId: string) => void;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [stream, setStream] = useState<Stream | null>(null);
  const [input, setInput] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const idRef = useRef(0);

  const ask = (raw: string) => {
    if (stream) return;
    const text = raw.trim();
    if (!text) return;
    const matched = matchQuestion(text);
    const answer = matched?.answer ?? fallbackAnswer;
    const label = matched ? matched.label : text;
    if (matched?.focusNodeId) {
      onFocusNode?.(matched.focusNodeId);
    }
    idRef.current += 1;
    const uid = idRef.current;
    setMessages((m) => [...m, { id: uid, role: "user", question: label }]);
    idRef.current += 1;
    setStream({ id: idRef.current, question: label, answer, lines: 0 });
  };

  useEffect(() => {
    if (!stream) return;
    if (stream.lines < stream.answer.lines.length) {
      const t = window.setTimeout(() => {
        setStream((s) => (s && s.id === stream.id ? { ...s, lines: s.lines + 1 } : s));
      }, 520);
      return () => window.clearTimeout(t);
    }
    const t = window.setTimeout(() => {
      setMessages((m) => [
        ...m,
        { id: stream.id, role: "assistant", question: stream.question, answer: stream.answer },
      ]);
      setStream(null);
    }, 420);
    return () => window.clearTimeout(t);
  }, [stream]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, stream]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = input;
    setInput("");
    ask(text);
  };

  const empty = messages.length === 0 && !stream;

  return (
    <div className="flex h-full flex-col">
      <div ref={scrollRef} className="scroll-slim min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-5 sm:px-6">
        {empty && (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <Logo size={46} />
            <p className="mt-4 font-display text-[26px] leading-tight text-ink">
              Ask your vault anything
            </p>
            <p className="mt-1.5 max-w-sm text-[13px] leading-relaxed text-fog">
              Answers are grounded in your documents, with citations you can verify. Try one of
              these:
            </p>
            <div className="mt-5 flex max-w-md flex-wrap justify-center gap-2 px-2">
              {demoQuestions.map((q) => (
                <button
                  key={q.id}
                  onClick={() => ask(q.label)}
                  className="rounded-full border border-line bg-white px-3.5 py-2 text-xs font-medium text-ink-soft shadow-sm transition hover:-translate-y-0.5 hover:border-gold hover:text-ink hover:shadow-md"
                >
                  {q.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m) =>
          m.role === "user" ? (
            <UserBubble key={m.id} text={m.question} />
          ) : (
            <AssistantBubble
              key={m.id}
              answer={m.answer!}
              linesShown={m.answer!.lines.length}
              done
              onCite={onCite}
            />
          ),
        )}

        {stream && (
          <>
            <UserBubble text={stream.question} />
            <AssistantBubble
              answer={stream.answer}
              linesShown={stream.lines}
              done={false}
              onCite={onCite}
            />
          </>
        )}
      </div>

      <div className="border-t border-line bg-parchment px-4 py-3 sm:px-6">
        {!empty && (
          <div className="mb-2.5 hidden flex-wrap gap-1.5 sm:flex">
            <span className="py-1 pr-1 text-[11px] font-medium text-fog">Try:</span>
            {demoQuestions.slice(0, 3).map((q) => (
              <button
                key={q.id}
                disabled={!!stream}
                onClick={() => ask(q.label)}
                className="rounded-full border border-line bg-cream px-2.5 py-1 text-[11px] font-medium text-ink-soft transition hover:border-gold hover:text-ink disabled:opacity-50"
              >
                {q.label}
              </button>
            ))}
          </div>
        )}
        <form onSubmit={submit} className="flex items-center gap-2">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask anything about your knowledge…"
            className="min-w-0 flex-1 rounded-full border border-line bg-white px-4 py-2.5 text-[13px] outline-none transition placeholder:text-fog/70 focus:border-gold focus:ring-2 focus:ring-gold-soft/60"
          />
          <button
            type="submit"
            disabled={!input.trim() || !!stream}
            title="Send"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-ink text-cream transition hover:-translate-y-px hover:shadow-md disabled:opacity-40"
          >
            <Send size={15} />
          </button>
        </form>
      </div>
    </div>
  );
}
