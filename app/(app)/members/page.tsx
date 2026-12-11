import { redirect } from "next/navigation";
import { workspaceMember } from "@/lib/warehouse/server";
import MembersClient from "./MembersClient";

export default async function MembersPage() {
  const { supabase, role } = await workspaceMember();
  if (role !== "admin") redirect("/inventory");
  const { data: members } = await supabase
    .from("members")
    .select("*")
    .order("created_at", { ascending: true });
  return <MembersClient initialMembers={members ?? []} />;
}
