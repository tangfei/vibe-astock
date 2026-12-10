import type { Config } from "tailwindcss";

export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        border: "hsl(var(--border))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        muted: { DEFAULT: "hsl(var(--muted))", foreground: "hsl(var(--muted-foreground))" },
        primary: { DEFAULT: "hsl(var(--primary))", foreground: "hsl(var(--primary-foreground))" },
        accent: { DEFAULT: "hsl(var(--accent))", foreground: "hsl(var(--accent-foreground))" },
        destructive: { DEFAULT: "hsl(var(--destructive))", foreground: "hsl(var(--destructive-foreground))" },
        card: { DEFAULT: "hsl(var(--card))", foreground: "hsl(var(--card-foreground))" },
        success: "hsl(var(--success))",
        danger: "hsl(var(--danger))",
        warning: "hsl(var(--warning))",
        info: "hsl(var(--info))",
      },
      // 字栈单源:真值在 index.css 的 --workspace-display-font / --workspace-mono-font
      // （@layer base :root），两边交叉注释；改字栈只改 CSS 那一份。
      fontFamily: {
        sans: ["var(--workspace-display-font)"],
        mono: ["var(--workspace-mono-font)"],
      },
      // 圆角单源:xl / lg 都吃 :root 的 --radius（改一处全生效）
      borderRadius: { "3xl": "14px", "2xl": "10px", xl: "var(--radius)", lg: "var(--radius)", md: "6px", sm: "4px" },
      boxShadow: {
        glass: "none",
        glow: "0 0 0 1px hsl(var(--primary) / .3)",
      },
    },
  },
  plugins: [require("@tailwindcss/typography")],
} satisfies Config;
