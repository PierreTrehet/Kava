import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: ["class"],
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["Inter", "system-ui", "-apple-system", "BlinkMacSystemFont", "Segoe UI", "sans-serif"],
        display: ["Inter", "system-ui", "-apple-system", "BlinkMacSystemFont", "Segoe UI", "sans-serif"]
      },
      colors: {
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        muted: "hsl(var(--muted))",
        accent: "hsl(var(--accent))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))"
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))"
        },
        cream: "#F5F1E9",
        mint: "#E9F3EE",
        sage: "#BFD9CD",
        emerald: "#1F6D58",
        coral: "#F06F4A",
        sand: "#EAD9BF",
        ink: "#5B6E67"
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
        xl: "1.25rem",
        "2xl": "2rem"
      },
      boxShadow: {
        soft: "0 6px 16px rgba(23, 60, 52, 0.08)",
        innerSoft: "inset 0 1px 0 rgba(255, 255, 255, 0.6)"
      },
      transitionTimingFunction: {
        "decelerate.120": "cubic-bezier(0.2, 0, 0, 1)",
        "decelerate.200": "cubic-bezier(0.2, 0, 0, 1)"
      }
    }
  },
  plugins: []
};

export default config;
