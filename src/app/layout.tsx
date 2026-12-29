import type { Metadata } from "next";
import { StudioNav } from "./StudioNav";
import { EditorNavigation } from "../features/listings/EditorNavigation";
import "../styles.css";
import "./studio.css";

export const metadata: Metadata = { title: "Marketplace Posting Assistant", description: "Draft once and prepare listings for each marketplace." };
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="en"><body>
    <a className="skip" href="#workspace">Skip to content</a>
    <EditorNavigation>
      <StudioNav />
      <main className="app-shell" id="workspace">
        <h1 className="sr-only">Marketplace Posting Assistant</h1>
        {children}
      </main>
    </EditorNavigation>
  </body></html>;
}
