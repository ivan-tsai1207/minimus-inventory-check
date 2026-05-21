"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import type { UserRole } from "@/lib/types";

async function getSupabase() {
  return createClient();
}

// 沒有 email 時自動產生內部用的假 email
function makeInternalEmail(name: string): string {
  const slug = name.trim().toLowerCase().replace(/\s+/g, ".").replace(/[^a-z0-9.]/g, "");
  const rand = Math.random().toString(36).slice(2, 7);
  return `${slug}.${rand}@minimus.internal`;
}


export async function getMembers() {
  const supabase = await getSupabase();
  const { data } = await supabase
    .from("members")
    .select("*")
    .order("created_at", { ascending: true });
  return data ?? [];
}

export async function addMember(name: string, email: string, role: UserRole, password?: string) {
  const supabase = await getSupabase();
  const admin = createAdminClient();

  // 若沒有填 email，產生內部用假 email
  const authEmail = email.trim() || makeInternalEmail(name);
  const hasRealEmail = !!email.trim();

  let authUserId: string | undefined;

  if (hasRealEmail) {
    // 有真實 email → 發送邀請信
    const { data: inviteData, error: inviteError } = await admin.auth.admin.inviteUserByEmail(authEmail, {
      data: { name, role },
    });
    if (inviteError && !inviteError.message.includes("already been registered")) {
      throw new Error(`無法發送邀請：${inviteError.message}`);
    }
    authUserId = inviteData?.user?.id;
  } else {
    // 沒有 email → 直接建立帳號（需要管理員提供初始密碼）
    if (!password) throw new Error("沒有 Email 的帳號必須設定初始密碼。");
    const { data: createData, error: createError } = await admin.auth.admin.createUser({
      email: authEmail,
      password,
      email_confirm: true,
      user_metadata: { name, role },
    });
    if (createError) throw new Error(`建立帳號失敗：${createError.message}`);
    authUserId = createData?.user?.id;
  }

  // 寫入 members 表（email 欄位存真實 email 或空字串）
  const { error } = await supabase.from("members").insert({
    name,
    email: email.trim() || authEmail, // 存假 email 供後續查詢 auth 用
    role,
    status: hasRealEmail ? "invited" : "active",
  });

  if (error) {
    if (authUserId) await admin.auth.admin.deleteUser(authUserId);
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

export async function resetMemberPassword(id: string, newPassword: string) {
  const supabase = await getSupabase();
  const admin = createAdminClient();

  if (newPassword.length < 8) throw new Error("密碼至少需要 8 個字元。");

  const { data: member } = await supabase
    .from("members").select("email").eq("id", id).single();
  if (!member?.email) throw new Error("找不到此成員。");

  const { data: users } = await admin.auth.admin.listUsers();
  const authUser = users?.users.find((u) => u.email === member.email);
  if (!authUser) throw new Error("此成員的登入帳號不存在，請重新新增。");

  const { error } = await admin.auth.admin.updateUserById(authUser.id, { password: newPassword });
  if (error) throw new Error(`重設失敗：${error.message}`);

  revalidatePath("/members");
}

export async function deleteMember(id: string) {
  const supabase = await getSupabase();
  const admin = createAdminClient();

  const { data: member } = await supabase
    .from("members").select("email").eq("id", id).single();

  await supabase.from("members").delete().eq("id", id);

  if (member?.email) {
    const { data: users } = await admin.auth.admin.listUsers();
    const authUser = users?.users.find((u) => u.email === member.email);
    if (authUser) await admin.auth.admin.deleteUser(authUser.id);
  }

  revalidatePath("/members");
}
