import { snapshot, workspaceMember } from "@/lib/warehouse/server";
import EventClient from "./EventClient";
export default async function EventPage() {
  const { memberId, role } = await workspaceMember();
  return (
    <EventClient
      initial={await snapshot("event")}
      actor={memberId}
      role={role}
    />
  );
}
