"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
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
  const admin = createAdminClient();

  // 1. 用 Admin API 發送邀請信，Supabase Auth 會自動建立帳號
  const { data: inviteData, error: inviteError } = await admin.auth.admin.inviteUserByEmail(email, {
    data: { name, role },
  });

  if (inviteError) {
    // 如果 email 已存在 Auth，直接繼續（只更新 members 表）
    if (!inviteError.message.includes("already been registered")) {
      throw new Error(`無法發送邀請：${inviteError.message}`);
    }
  }

  // 2. 寫入 members 表
  const { error } = await supabase
    .from("members")
    .insert({ name, email, role, status: "invited" });

  if (error) {
    // 如果 members 表插入失敗，撤銷剛建立的 Auth 帳號
    if (inviteData?.user?.id) {
      await admin.auth.admin.deleteUser(inviteData.user.id);
    }
    throw new Error(`新增失敗：${error.message}`);
  }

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
  const admin = createAdminClient();

  // 取得 email，以便從 Auth 刪除
  const { data: member } = await supabase
    .from("members")
    .select("email")
    .eq("id", id)
    .single();

  // 從 members 表刪除
  await supabase.from("members").delete().eq("id", id);

  // 同步從 Supabase Auth 刪除（找出 auth user id 再刪）
  if (member?.email) {
    const { data: users } = await admin.auth.admin.listUsers();
    const authUser = users?.users.find((u) => u.email === member.email);
    if (authUser) {
      await admin.auth.admin.deleteUser(authUser.id);
    }
  }

  revalidatePath("/members");
}
