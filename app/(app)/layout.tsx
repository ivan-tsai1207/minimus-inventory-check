import { redirect } from "next/navigation";
import { currentMember } from "@/lib/auth/requireRole";
import Sidebar from "./components/Sidebar";
import "./workspace.css";
export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { email, member, lookupFailed } = await currentMember();
  if (!email) redirect("/login");
  const active = member?.status === "active";
  return (
    <div className="workspace">
      <Sidebar email={email} active={active} />
      {active ? (
        children
      ) : (
        <main className="work">
          <h1>{lookupFailed ? "暫時無法讀取帳號狀態" : "此帳號尚未開通盤點權限"}</h1>
          <p>
            {lookupFailed
              ? "請重新整理後再試。"
              : "請向管理員確認成員狀態，或登出後使用其他帳號。"}
          </p>
        </main>
      )}
    </div>
  );
}
