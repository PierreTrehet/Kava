import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: "class",
  theme: {
    extend: {
      fontFamily: {
        sans: ["Manrope Variable", "Segoe UI", "system-ui", "-apple-system", "BlinkMacSystemFont", "sans-serif"],
        display: ["Manrope Variable", "Segoe UI", "system-ui", "-apple-system", "BlinkMacSystemFont", "sans-serif"]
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
        cream: "#FBF5EB",
        mint: "#E9EFDD",
        sage: "#A9D2B3",
        emerald: "#125B32",
        coral: "#A6371D",
        sand: "#E9D8A6",
        ink: "#092E24",
        deep: "#092E24",
        lagoon: "#17603C",
        mist: "#F3F8F4",
        sun: "#FFCD45"
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
        xl: "1.25rem",
        "2xl": "2rem",
        "3xl": "2.25rem"
      },
      boxShadow: {
        soft: "0 18px 40px rgba(15, 36, 30, 0.10)",
        innerSoft: "inset 0 1px 0 rgba(255, 255, 255, 0.75)",
        shell: "0 32px 80px rgba(8, 27, 21, 0.16)",
        card: "0 14px 30px rgba(15, 36, 30, 0.08)"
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
