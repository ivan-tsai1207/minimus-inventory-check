"use server";

import { createAdminClient } from "@/lib/supabase/admin";

// 用帳號名稱找出對應的 email（使用 admin client 繞過 RLS）
export async function lookupEmailByUsername(username: string): Promise<string | null> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("members")
    .select("email")
    .ilike("name", username.trim())
    .eq("status", "active")
    .limit(1)
    .maybeSingle();
  return data?.email ?? null;
}

// 發送忘記密碼信（先用帳號名稱查出 email，再發送）
export async function sendPasswordReset(identifier: string, siteUrl: string): Promise<void> {
  const admin = createAdminClient();

  let email = identifier.trim();

  // 如果不含 @ 就當作帳號名稱查詢
  if (!email.includes("@")) {
    const { data } = await admin
      .from("members")
      .select("email")
      .ilike("name", email)
      .limit(1)
      .maybeSingle();
    if (!data?.email) throw new Error("找不到此帳號，請確認帳號名稱是否正確。");
    email = data.email;
  }

  // 透過 Supabase Auth 發送重設密碼信
  const { createClient } = await import("@/lib/supabase/server");
  const supabase = await createClient();
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: `${siteUrl}/auth/callback?next=/auth/reset-password`,
  });
  if (error) throw new Error("發送失敗，請稍後再試。");
}
