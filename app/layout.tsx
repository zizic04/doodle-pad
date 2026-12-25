import type { Metadata, Viewport } from "next";

import { TooltipProvider } from "@/components/ui/tooltip";
import "./globals.css";

export const metadata: Metadata = {
  title: "纸间",
  description: "一间只属于你的手绘草稿室。方框、箭头和随手画，都带着一点手抖。",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#ffffff",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="zh-CN"
      className="h-full antialiased"
    >
      <body className="h-full overflow-hidden">
        <TooltipProvider delayDuration={350}>{children}</TooltipProvider>
      </body>
    </html>
  );
}
