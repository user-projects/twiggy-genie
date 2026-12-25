"use client";
import { useState, type FormEvent } from "react";
import { api } from "./api";
import { DEFAULT_PROFILE, ProfileFields } from "./ProfileFields";

export function Auth({ onDone }: { onDone: () => Promise<void> }) {
  const [mode, setMode] = useState<"guest" | "signup" | "login">("guest");
  const [profile, setProfile] = useState(DEFAULT_PROFILE);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    const p = { ...profile, address: profile.address || undefined };
    setBusy(true); setError("");
    try {
      if (mode === "guest") await api("/api/auth/guest", { method: "POST", body: p });
      if (mode === "login") await api("/api/auth/login", { method: "POST", body: { email: f.email, password: f.password } });
      if (mode === "signup") await api("/api/auth/signup", { method: "POST", body: { name: f.name, email: f.email, password: f.password, profile: p } });
      await onDone();
    } catch (err) { setError((err as Error).message); setBusy(false); }
  }

  const action = { guest: "Start ordering", signup: "Create account", login: "Log in" }[mode];
  return (
    <main className="auth">
      <section className="auth-story">
        <p className="brand">Twiggy Genie</p>
        <h1>Say what you feel like eating.</h1>
        <p className="lead">Genie finds it, leaves out what you can&apos;t eat, and orders only after you say yes.</p>
        <div className="slip sample" aria-label="Example order">
          <p className="slip-title">“Something spicy under 300, no peanuts”</p>
          <ul className="lines"><li><span className="mark veg" /><span className="grow">Mysore Masala Dosa</span><span>₹272</span></li></ul>
          <p className="slip-foot"><span>About 20 minutes</span><strong>₹272</strong></p>
        </div>
      </section>
      <section className="auth-form">
        <div className="tabs" role="tablist">
          {([["guest", "Try it now"], ["signup", "Sign up"], ["login", "Log in"]] as const).map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={mode === k} onClick={() => { setMode(k); setError(""); }}>{label}</button>
          ))}
        </div>
        <form onSubmit={submit}>
          {mode === "guest" && <p className="hint">No account needed. Your cart and orders stay in this browser for 14 days.</p>}
          {mode === "signup" && <label>Name<input name="name" required maxLength={60} autoComplete="name" /></label>}
          {mode !== "guest" && (
            <>
              <label>Email<input name="email" type="email" required autoComplete="email" /></label>
              <label>Password<input name="password" type="password" required minLength={mode === "signup" ? 8 : 1} autoComplete={mode === "signup" ? "new-password" : "current-password"} /></label>
            </>
          )}
          {mode !== "login" && <ProfileFields value={profile} onChange={setProfile} />}
          {error && <p className="error" role="alert">{error}</p>}
          <button className="btn primary" disabled={busy}>{busy ? "One moment…" : action}</button>
        </form>
      </section>
    </main>
  );
}
