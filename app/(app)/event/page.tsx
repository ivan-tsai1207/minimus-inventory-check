import { snapshot, workspaceMember } from "@/lib/warehouse/server";
import EventList from "./EventList";
export default async function EventPage() {
  const { memberId, role } = await workspaceMember();
  return (
    <EventList
      initial={await snapshot("events")}
      actor={memberId}
      role={role}
    />
  );
}
