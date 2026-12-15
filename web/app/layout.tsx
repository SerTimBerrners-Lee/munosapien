import type { Metadata, Viewport } from "next";
import type { ReactNode, ReactElement } from "react";
import "@fontsource-variable/inter/index.css";
import "maplibre-gl/dist/maplibre-gl.css";
import "./base.css";
import "./session.css";

export const metadata: Metadata = {
  title: "Munosapien",
  description: "Прогулки и поручения с местными жителями в прямом эфире",
  icons: { icon: "/icon.svg" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#ffffff",
};

export default function RootLayout({ children }: { children: ReactNode }): ReactElement {
  return (
    <html lang="ru">
      <body>{children}</body>
    </html>
  );
}
