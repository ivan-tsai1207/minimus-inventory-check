import { createClient } from "@/lib/supabase/server";
import MembersClient from "./MembersClient";

export default async function MembersPage() {
  const supabase = await createClient();
  const { data: members } = await supabase
    .from("members")
    .select("*")
    .order("created_at", { ascending: true });
  return <MembersClient initialMembers={members ?? []} />;
}
