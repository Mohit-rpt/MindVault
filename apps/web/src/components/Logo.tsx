import { Brain } from "lucide-react";

export default function Logo({ size = 34 }: { size?: number }) {
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full bg-ink"
      style={{ width: size, height: size }}
    >
      <Brain
        size={Math.round(size * 0.58)}
        strokeWidth={1.6}
        className="text-cream"
      />
    </span>
  );
}
