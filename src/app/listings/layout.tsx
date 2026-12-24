import { requireUser } from "../../auth/session";
import { AuthButton } from "../../features/auth/AuthButton";

export const dynamic = "force-dynamic";
export default async function ListingsLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  return <><header className="account"><span>Signed in as <strong>{user.name}</strong></span><AuthButton signOut /></header>{children}</>;
}
