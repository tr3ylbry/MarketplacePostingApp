import { AuthButton } from "../../features/auth/AuthButton";

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return <section className="signin-layout">
    <div>
      <p className="panel-kicker">Listing Studio</p>
      <h2>Prepare once. Sell across marketplaces.</h2>
      <p>Write your listing, arrange photos and review the copy for each site. Track the ads you post yourself, all in one private workspace.</p>
    </div>
    <div className="panel">
      <h3>Sign in</h3><p>Use your GitHub account to open your inventory. Signing in never publishes a listing.</p>
    {error ? <p role="alert">Sign-in was unsuccessful. Please try again.</p> : null}<AuthButton />
    </div>
  </section>;
}
