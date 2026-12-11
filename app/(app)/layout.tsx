import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import Sidebar from "./components/Sidebar";
import "./workspace.css";
export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect("/login");
  const { data, error } = await db
    .from("members")
    .select("status")
    .eq("email", user.email)
    .maybeSingle();
  const active = !error && data?.status === "active";
  return (
    <div className="workspace">
      <Sidebar email={user.email || ""} active={active} />
      {active ? (
        children
      ) : (
        <main className="work">
          <h1>{error ? "暫時無法讀取帳號狀態" : "此帳號尚未開通盤點權限"}</h1>
          <p>
            {error
              ? "請重新整理後再試。"
              : "請向管理員確認成員狀態，或登出後使用其他帳號。"}
          </p>
        </main>
      )}
    </div>
  );
}
