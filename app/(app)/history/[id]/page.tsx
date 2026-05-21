import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import HistoryDetailClient from "./HistoryDetailClient";

export default async function HistoryDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: session } = await supabase
    .from("inventory_sessions")
    .select("*, inventory_rows(*)")
    .eq("id", id)
    .single();

  if (!session) notFound();

  return <HistoryDetailClient session={session} />;
}
