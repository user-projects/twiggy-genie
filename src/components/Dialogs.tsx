"use client";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api } from "./api";
import { ProfileFields, type ProfileValues } from "./ProfileFields";

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()} aria-label={title}>
      <div className="dialog-body">
        <header><h2>{title}</h2><button className="btn quiet" onClick={() => ref.current?.close()}>Close</button></header>
        {children}
      </div>
    </dialog>
  );
}

function Copy({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return <button type="button" className="btn" onClick={() => navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); })}>{done ? "Copied" : label}</button>;
}

export function ProfileDialog({ profile, onClose, onSaved }: { profile: ProfileValues; onClose: () => void; onSaved: () => void }) {
  const [value, setValue] = useState(profile);
  const [error, setError] = useState("");
  async function save(e: FormEvent) {
    e.preventDefault();
    try { await api("/api/me", { method: "PUT", body: { ...value, address: value.address || undefined } }); onSaved(); }
    catch (err) { setError((err as Error).message); }
  }
  return (
    <Dialog title="Your food profile" onClose={onClose}>
      <form onSubmit={save}>
        <ProfileFields value={value} onChange={setValue} />
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn primary">Save profile</button>
      </form>
    </Dialog>
  );
}

export function ConnectDialog({ onClose }: { onClose: () => void }) {
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const url = `${location.origin}/mcp`;
  const claude = JSON.stringify({ mcpServers: { twiggy: { command: "npx", args: ["-y", "mcp-remote", url, "--header", "Authorization:${TWIGGY_AUTH}"], env: { TWIGGY_AUTH: `Bearer ${token}` } } } }, null, 2);
  const cursor = JSON.stringify({ mcpServers: { twiggy: { url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2);
  return (
    <Dialog title="Use Twiggy in another assistant" onClose={onClose}>
      <p>Order from Claude Desktop, Cursor or any app that supports MCP. Your diet and allergies apply there too.</p>
      {!token ? (
        <><button className="btn primary" onClick={() => api<{ token: string }>("/api/tokens", { method: "POST" }).then((r) => setToken(r.token), (e) => setError(e.message))}>Create access token</button>
          {error && <p className="error" role="alert">{error}</p>}</>
      ) : (
        <>
          <p>Shown once. Anyone with this token can order as you, so keep it private.</p>
          <h3>Claude Desktop</h3><pre>{claude}</pre><Copy text={claude} label="Copy Claude config" />
          <h3>Cursor</h3><pre>{cursor}</pre><Copy text={cursor} label="Copy Cursor config" />
        </>
      )}
    </Dialog>
  );
}

export function ShareDialog({ onClose }: { onClose: () => void }) {
  const [link, setLink] = useState("");
  const [error, setError] = useState("");
  useEffect(() => { api<{ code: string }>("/api/cart/share", { method: "POST" }).then((r) => setLink(`${location.origin}/g/${r.code}`), (e) => setError(e.message)); }, []);
  return (
    <Dialog title="Order with friends" onClose={onClose}>
      <p>Friends with this link can add dishes from the same restaurant to your cart. Only you can place the order.</p>
      {error ? <p className="error" role="alert">{error}</p> : link ? <><pre>{link}</pre><Copy text={link} label="Copy link" /></> : <p>Making a link…</p>}
    </Dialog>
  );
}
