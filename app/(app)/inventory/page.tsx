import { createClient } from "@/lib/supabase/server";
import InventoryClient from "./InventoryClient";

export default async function InventoryPage() {
  const supabase = await createClient();

  const { data: session } = await supabase
    .from("inventory_sessions")
    .select("*, inventory_rows(*)")
    .eq("status", "active")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const { data: { user } } = await supabase.auth.getUser();

  return <InventoryClient initialSession={session} userEmail={user?.email ?? ""} />;
}
