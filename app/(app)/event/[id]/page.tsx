import { notFound } from "next/navigation";
import { snapshot, workspaceMember } from "@/lib/warehouse/server";
import EventClient from "../EventClient";

export default async function EventDetail({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647) notFound();
  const { memberId, role, supabase } = await workspaceMember();
  const [event, activityPermission] = await Promise.all([
    snapshot("event", id),
    role === "operator" ? supabase.rpc("can_manage_activities") : null,
  ]);
  if (!event) notFound();
  return <EventClient key={id} initial={event} actor={memberId} role={role}
    canManageActivity={activityPermission?.data === true || role === "admin" || role === "manager"} />;
}
