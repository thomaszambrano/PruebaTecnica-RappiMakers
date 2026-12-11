import type { Config } from "tailwindcss";

export default {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        // Paleta Rappi: naranja de marca sobre fondo oscuro de sala de monitoreo.
        rappi: { DEFAULT: "#FF441F", soft: "#FF7A5C" },
        ink: { DEFAULT: "#0B0E14", soft: "#151A23", line: "#222A36" },
      },
    },
  },
  plugins: [],
} satisfies Config;
