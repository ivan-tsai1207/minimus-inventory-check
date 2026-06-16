"use server";

import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth/requireRole";
import { createAdminClient } from "@/lib/supabase/admin";
import type { UserRole } from "@/lib/types";

function makeInternalEmail(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ".")
    .replace(/[^a-z0-9.]/g, "");
  const rand = Math.random().toString(36).slice(2, 7);
  return `${slug}.${rand}@minimus.internal`;
}

export async function getMembers() {
  const { supabase } = await requireRole(["admin"]);
  const { data } = await supabase
    .from("members")
    .select("*")
    .order("created_at", { ascending: true });
  return data ?? [];
}

export async function addMember(
  name: string,
  email: string,
  role: UserRole,
  password?: string
) {
  const { supabase } = await requireRole(["admin"]);
  const admin = createAdminClient();

  const authEmail = email.trim() || makeInternalEmail(name);
  const hasRealEmail = !!email.trim();

  let authUserId: string | undefined;

  if (hasRealEmail) {
    const { data: inviteData, error: inviteError } =
      await admin.auth.admin.inviteUserByEmail(authEmail, {
        data: { name, role },
      });
    if (
      inviteError &&
      !inviteError.message.includes("already been registered")
    ) {
      throw new Error(`無法發送邀請：${inviteError.message}`);
    }
    authUserId = inviteData?.user?.id;
  } else {
    if (!password) throw new Error("沒有 Email 的帳號必須設定初始密碼。");
    const { data: createData, error: createError } =
      await admin.auth.admin.createUser({
        email: authEmail,
        password,
        email_confirm: true,
        user_metadata: { name, role },
      });
    if (createError) throw new Error(`建立帳號失敗：${createError.message}`);
    authUserId = createData?.user?.id;
  }

  const { error } = await supabase.from("members").insert({
    name,
    email: email.trim() || authEmail,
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
  const { supabase } = await requireRole(["admin"]);
  const { error } = await supabase
    .from("members")
    .update({ role })
    .eq("id", id);
  if (error) throw new Error(`DB_UPDATE_FAILED: ${error.message}`);
  revalidatePath("/members");
}

export async function toggleMemberStatus(id: string, currentStatus: string) {
  const { supabase } = await requireRole(["admin"]);
  const admin = createAdminClient();
  const newStatus = currentStatus === "active" ? "disabled" : "active";

  const { data: member } = await supabase
    .from("members")
    .select("email")
    .eq("id", id)
    .single();

  const { error: dbError } = await supabase
    .from("members")
    .update({ status: newStatus })
    .eq("id", id);
  if (dbError) throw new Error(`DB_UPDATE_FAILED: ${dbError.message}`);

  // Sync ban state to Supabase Auth so disabled users cannot obtain new sessions
  // TD-011: listUsers() is O(n); improve by storing auth_user_id in members table
  if (member?.email) {
    const { data: users } = await admin.auth.admin.listUsers();
    const authUser = users?.users.find((u) => u.email === member.email);
    if (authUser) {
      await admin.auth.admin.updateUserById(authUser.id, {
        ban_duration: newStatus === "disabled" ? "876000h" : "none",
      });
    }
  }

  revalidatePath("/members");
}

export async function resetMemberPassword(id: string, newPassword: string) {
  const { supabase } = await requireRole(["admin"]);
  const admin = createAdminClient();

  if (newPassword.length < 8) throw new Error("密碼至少需要 8 個字元。");

  const { data: member } = await supabase
    .from("members")
    .select("email")
    .eq("id", id)
    .single();
  if (!member?.email) throw new Error("找不到此成員。");

  const { data: users } = await admin.auth.admin.listUsers();
  const authUser = users?.users.find((u) => u.email === member.email);
  if (!authUser) throw new Error("此成員的登入帳號不存在，請重新新增。");

  const { error } = await admin.auth.admin.updateUserById(authUser.id, {
    password: newPassword,
  });
  if (error) throw new Error(`重設失敗：${error.message}`);

  revalidatePath("/members");
}

export async function deleteMember(id: string) {
  const { supabase } = await requireRole(["admin"]);
  const admin = createAdminClient();

  const { data: member } = await supabase
    .from("members")
    .select("email")
    .eq("id", id)
    .single();

  // Delete Auth user first to prevent orphan active sessions
  if (member?.email) {
    const { data: users } = await admin.auth.admin.listUsers();
    const authUser = users?.users.find((u) => u.email === member.email);
    if (authUser) {
      const { error: authError } = await admin.auth.admin.deleteUser(
        authUser.id
      );
      if (authError)
        throw new Error(`AUTH_DELETE_FAILED: ${authError.message}`);
    }
  }

  const { error: dbError } = await supabase
    .from("members")
    .delete()
    .eq("id", id);
  if (dbError) throw new Error(`DB_DELETE_FAILED: ${dbError.message}`);

  revalidatePath("/members");
}
