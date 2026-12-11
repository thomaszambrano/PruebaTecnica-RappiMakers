import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // dataset.json se importa directo desde src/data: no hace falta nada especial,
  // Next lo resuelve con resolveJsonModule y queda embebido en el bundle del servidor.
};

export default nextConfig;
