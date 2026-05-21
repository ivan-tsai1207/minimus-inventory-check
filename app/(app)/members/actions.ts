"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import type { UserRole } from "@/lib/types";

async function getSupabase() {
  return createClient();
}

export async function getMembers() {
  const supabase = await getSupabase();
  const { data } = await supabase
    .from("members")
    .select("*")
    .order("created_at", { ascending: true });
  return data ?? [];
}

export async function addMember(name: string, email: string, role: UserRole) {
  const supabase = await getSupabase();
  const { error } = await supabase.from("members").insert({ name, email, role, status: "invited" });
  if (error) throw error;
  revalidatePath("/members");
}

export async function updateMemberRole(id: string, role: UserRole) {
  const supabase = await getSupabase();
  await supabase.from("members").update({ role }).eq("id", id);
  revalidatePath("/members");
}

export async function toggleMemberStatus(id: string, currentStatus: string) {
  const supabase = await getSupabase();
  const newStatus = currentStatus === "active" ? "disabled" : "active";
  await supabase.from("members").update({ status: newStatus }).eq("id", id);
  revalidatePath("/members");
}

export async function deleteMember(id: string) {
  const supabase = await getSupabase();
  await supabase.from("members").delete().eq("id", id);
  revalidatePath("/members");
}
