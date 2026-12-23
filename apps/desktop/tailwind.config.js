/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        surface: {
          950: '#0a0b10',
          900: '#10121a',
          850: '#151824',
          800: '#1c2030',
          700: '#262b40',
        },
        accent: {
          500: '#7c5cff',
          400: '#957aff',
          600: '#6442f5',
        },
        roseaccent: {
          500: '#f43f5e',
          400: '#fb7185',
        },
      },
      fontFamily: {
        sans: ['"Segoe UI"', '"Be Vietnam Pro"', 'Inter', 'system-ui', 'sans-serif'],
        mono: ['"Cascadia Code"', '"JetBrains Mono"', 'Consolas', 'monospace'],
      },
    },
  },
  plugins: [],
};
