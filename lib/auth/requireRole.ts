import { createClient } from "@/lib/supabase/server";
import type { UserRole } from "@/lib/types";

type AuthResult = {
  supabase: Awaited<ReturnType<typeof createClient>>;
  userEmail: string;
  memberId: string;
  role: UserRole;
};

export async function requireRole(allowed: UserRole[]): Promise<AuthResult> {
  const supabase = await createClient();

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();
  if (authError || !user?.email) throw new Error("UNAUTHORIZED");

  const { data: member, error: memberError } = await supabase
    .from("members")
    .select("id, role, status")
    .eq("email", user.email)
    .single();

  if (memberError || !member) throw new Error("MEMBER_NOT_FOUND");
  if (member.status !== "active") throw new Error("ACCOUNT_DISABLED");
  if (!allowed.includes(member.role as UserRole)) throw new Error("FORBIDDEN");

  return {
    supabase,
    userEmail: user.email,
    memberId: member.id,
    role: member.role as UserRole,
  };
}
