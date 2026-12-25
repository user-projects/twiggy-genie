import type { Metadata, Viewport } from "next";
import "@fontsource/baloo-2/600.css";
import "@fontsource/baloo-2/700.css";
import "@fontsource/mukta/400.css";
import "@fontsource/mukta/600.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Genie by Twiggy",
  description: "Say what you feel like eating. Genie finds it, checks it's safe for you, and orders only after you say yes.",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#0e4b3a" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="en-IN"><body>{children}</body></html>;
}
