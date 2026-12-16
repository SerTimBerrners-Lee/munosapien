import type { Metadata } from "next";
import type { ReactElement, ReactNode } from "react";
import "maplibre-gl/dist/maplibre-gl.css";
import "../base.css";
import "../session.css";

export const metadata: Metadata = {
  title: "Карта и заказы | Munosapien",
  robots: { index: false, follow: false },
};

export default function AppLayout({ children }: { children: ReactNode }): ReactElement {
  return <>{children}</>;
}
