/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Inter var"', 'Inter', 'ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      colors: {
        ink: {
          50: '#f7f8f9',
          100: '#eef0f2',
          200: '#dde1e5',
          300: '#c3c9d0',
          400: '#98a2ad',
          500: '#6b7480',
          600: '#4d545e',
          700: '#3a4049',
          800: '#252a31',
          900: '#15181d',
          950: '#0b0d10',
        },
        accent: {
          50: '#eefaf6',
          100: '#d5f3e8',
          200: '#ade6d3',
          300: '#78d3b8',
          400: '#43b999',
          500: '#219d80',
          600: '#127e67',
          700: '#0f6454',
          800: '#0f5045',
          900: '#0d423a',
        },
      },
      boxShadow: {
        card: '0 1px 2px 0 rgb(16 24 40 / 0.04), 0 1px 3px 0 rgb(16 24 40 / 0.06)',
        pop: '0 12px 32px -12px rgb(16 24 40 / 0.24)',
      },
      borderRadius: {
        xl: '0.875rem',
        '2xl': '1.125rem',
      },
      keyframes: {
        shimmer: { '100%': { transform: 'translateX(100%)' } },
        'fade-in': { from: { opacity: '0', transform: 'translateY(4px)' }, to: { opacity: '1', transform: 'translateY(0)' } },
      },
      animation: {
        'fade-in': 'fade-in 180ms ease-out',
      },
    },
  },
  plugins: [],
};
