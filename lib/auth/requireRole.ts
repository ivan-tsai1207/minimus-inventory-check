import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import type { UserRole } from "@/lib/types";

// Share only within this server render. A subsequent request checks the user and membership again.
export const currentMember = cache(async () => {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  const email = authError ? null : user?.email;
  if (!email) return { supabase, email: null, member: null, lookupFailed: false };

  const { data: member, error } = await supabase
    .from("members")
    .select("id, role, status")
    .eq("email", email)
    .maybeSingle();
  return { supabase, email, member: error ? null : member, lookupFailed: !!error };
});

export async function requireRole(allowed: UserRole[]) {
  const { supabase, email, member } = await currentMember();
  if (!email) throw new Error("UNAUTHORIZED");
  if (!member) throw new Error("MEMBER_NOT_FOUND");
  if (member.status !== "active") throw new Error("ACCOUNT_DISABLED");
  const role = member.role as UserRole;
  if (!allowed.includes(role)) throw new Error("FORBIDDEN");
  return { supabase, userEmail: email, memberId: member.id as string, role };
}
