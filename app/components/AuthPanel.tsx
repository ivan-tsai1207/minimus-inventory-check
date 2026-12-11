import type { ReactNode } from "react";
import Link from "next/link";
import "./auth.css";

export default function AuthPanel({ title, children, back = false }: {
  title: string;
  children: ReactNode;
  back?: boolean;
}) {
  return (
    <main className="auth-page">
      <section className="auth-panel" aria-labelledby="auth-title">
        <header>
          <span className="auth-brand">MINIMUS</span>
          <h1 id="auth-title">{title}</h1>
        </header>
        <div className="auth-content">
          {children}
          {back && <Link className="auth-link" href="/login">回到登入頁</Link>}
        </div>
      </section>
    </main>
  );
}
