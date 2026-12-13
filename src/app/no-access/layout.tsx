// Sign-in, code and no-access pages: their own small stylesheet (globals.css).
import type { ReactNode } from "react";
import "../globals.css";

export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
