import React from 'react';

export type AIProcessingIndicatorSize = 'xs' | 'sm' | 'md' | 'lg';

interface AIProcessingIndicatorProps {
  size?: AIProcessingIndicatorSize;
  label?: string;
  className?: string;
}

const SIZE_PX: Record<AIProcessingIndicatorSize, number> = {
  xs: 14,
  sm: 20,
  md: 28,
  lg: 36,
};

const SEGMENT_COUNT = 16;
const WAVE_DURATION_SEC = 1.8;
const COLOR_DURATION_SEC = 7.2;

/**
 * Reusable circular 16-segment pill ring indicator with continuous clockwise
 * rotation and electric-blue -> violet -> magenta-pink gradient progression.
 */
export const AIProcessingIndicator: React.FC<AIProcessingIndicatorProps> = ({
  size = 'sm',
  label = 'Processing',
  className = '',
}) => {
  const px = SIZE_PX[size];

  return (
    <span
      role="status"
      aria-label={label}
      className={`inline-flex items-center justify-center shrink-0 mv-ai-indicator ${className}`.trim()}
      style={{ width: px, height: px }}
    >
      <svg
        viewBox="0 0 48 48"
        width={px}
        height={px}
        fill="none"
        aria-hidden="true"
        className="mv-ai-ring"
      >
        {Array.from({ length: SEGMENT_COUNT }, (_, idx) => {
          const angle = (360 / SEGMENT_COUNT) * idx;
          const waveDelay = -((WAVE_DURATION_SEC / SEGMENT_COUNT) * (SEGMENT_COUNT - idx));
          const colorDelay = -((COLOR_DURATION_SEC / SEGMENT_COUNT) * (SEGMENT_COUNT - idx) * 0.25);

          return (
            <g key={idx} transform={`rotate(${angle} 24 24)`}>
              <line
                x1="24"
                y1="10.5"
                x2="24"
                y2="5.5"
                strokeWidth="3.1"
                strokeLinecap="round"
                strokeDasharray="12"
                className="mv-ai-segment"
                style={{
                  animationDelay: `${waveDelay.toFixed(3)}s, ${colorDelay.toFixed(3)}s`,
                }}
              />
            </g>
          );
        })}
      </svg>
    </span>
  );
};
