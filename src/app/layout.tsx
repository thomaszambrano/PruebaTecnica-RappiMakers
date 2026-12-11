import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Disponibilidad de tiendas · Rappi",
  description:
    "Dashboard y asistente conversacional sobre la disponibilidad histórica de tiendas. Prueba técnica AI Interns 2026.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
