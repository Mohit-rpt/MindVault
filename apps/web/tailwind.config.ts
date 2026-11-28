import type { Config } from 'tailwindcss';

export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  darkMode: ['class', '[data-theme="graphite"]'],
  theme: {
    extend: {
      colors: {
        theme: {
          bg: 'var(--bg-app)',
          sidebar: 'var(--bg-sidebar)',
          surface: 'var(--bg-surface)',
          'surface-secondary': 'var(--bg-surface-secondary)',
          'surface-hover': 'var(--bg-surface-hover)',
          text: 'var(--text-primary)',
          'text-secondary': 'var(--text-secondary)',
          'text-muted': 'var(--text-muted)',
          border: 'var(--border-color)',
          'border-subtle': 'var(--border-subtle)',
          accent: 'var(--accent-color)',
          'accent-hover': 'var(--accent-hover)',
          'accent-light': 'var(--accent-light)',
          user: 'var(--bg-user-bubble)',
          code: 'var(--code-bg)',
        },
        vault: {
          50: '#f8fafc',
          100: '#f1f5f9',
          200: '#e2e8f0',
          300: '#cbd5e1',
          400: '#94a3b8',
          500: '#64748b',
          600: '#475569',
          700: '#334155',
          800: '#1e293b',
          900: '#0f172a',
          950: '#020617',
        },
        brand: {
          DEFAULT: '#8B7860',
          dark: '#786650',
          accent: '#B8A68B',
        },
        cream: '#f6f1e6',
        'cream-deep': '#ece4d1',
        parchment: '#fdfbf4',
        ink: {
          DEFAULT: '#1e1a12',
          soft: '#57503f',
        },
        'ink-soft': '#57503f',
        fog: '#8b8271',
        line: '#e3dbc7',
        gold: {
          DEFAULT: '#b3872c',
          soft: '#eedcae',
        },
        'gold-soft': '#eedcae',
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'monospace'],
        display: ['"Instrument Serif"', 'Georgia', '"Times New Roman"', 'serif'],
      },
      spacing: {
        31: '7.75rem',
        39: '9.75rem',
      },
      boxShadow: {
        subtle: '0 1px 3px rgba(0, 0, 0, 0.04), 0 1px 2px rgba(0, 0, 0, 0.02)',
        composer: '0 4px 20px -2px rgba(0, 0, 0, 0.06), 0 2px 6px -1px rgba(0, 0, 0, 0.04)',
        modal: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)',
      },
      animation: {
        float: 'float 7s ease-in-out infinite',
        'spin-slower': 'spin-slow 46s linear infinite',
        'orbit-slow': 'spin-slow 72s linear infinite',
        dash: 'dash 1.2s linear infinite',
        'dash-flow': 'dash-flow 1.4s linear infinite',
        'pulse-ring': 'pulse-ring 2.2s cubic-bezier(0.22, 1, 0.36, 1) infinite',
        'hub-breathe': 'hub-breathe 4.5s ease-in-out infinite',
        blink: 'blink 1.05s step-end infinite',
        'bounce-dot': 'bounce-dot 1.1s ease-in-out infinite',
      },
      keyframes: {
        float: {
          '0%, 100%': { transform: 'translateY(0)' },
          '50%': { transform: 'translateY(-12px)' },
        },
        'spin-slow': {
          to: { transform: 'rotate(360deg)' },
        },
        dash: {
          to: { strokeDashoffset: '-22' },
        },
        'dash-flow': {
          from: { strokeDashoffset: '24' },
          to: { strokeDashoffset: '0' },
        },
        blink: {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0' },
        },
        'bounce-dot': {
          '0%, 80%, 100%': { transform: 'translateY(0)', opacity: '0.35' },
          '40%': { transform: 'translateY(-4px)', opacity: '1' },
        },
        fadeUp: {
          from: { opacity: '0', transform: 'translateY(8px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        'pulse-ring': {
          '0%': { transform: 'scale(0.92)', opacity: '0.78' },
          '70%, 100%': { transform: 'scale(1.68)', opacity: '0' },
        },
        'hub-breathe': {
          '0%, 100%': { opacity: '0.55', transform: 'scale(1)' },
          '50%': { opacity: '0.85', transform: 'scale(1.07)' },
        },
        'grow-x': {
          from: { transform: 'scaleX(0)' },
          to: { transform: 'scaleX(1)' },
        },
        memorySweep: {
          '0%': { left: '0%', opacity: '0' },
          '8%': { opacity: '1' },
          '86%': { opacity: '1' },
          '100%': { left: 'calc(100% - 12px)', opacity: '0' },
        },
        'ping-soft': {
          '0%': { transform: 'scale(1)', opacity: '0.75' },
          '100%': { transform: 'scale(2.4)', opacity: '0' },
        },
        nodePulse: {
          '0%, 100%': { opacity: '0.45' },
          '50%': { opacity: '1' },
        },
        caretBlink: {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0' },
        },
        chipPop: {
          '0%': { opacity: '0', transform: 'translateY(8px) scale(0.9)' },
          '60%': { opacity: '1', transform: 'translateY(-1px) scale(1.03)' },
          '100%': { opacity: '1', transform: 'translateY(0) scale(1)' },
        },
      },
    },
  },
  plugins: [],
} satisfies Config;
