import { notFound } from "next/navigation";
import { parseEventId } from "@/lib/warehouse/boxes";
import { snapshot, workspaceMember } from "@/lib/warehouse/server";
import BoxList from "../../../inventory/boxes/BoxList";

export default async function EventBoxesPage({ params }: { params: Promise<{ id: string }> }) {
  const eventId = parseEventId((await params).id);
  if (!eventId) notFound();
  const { memberId, role } = await workspaceMember();
  const initial = await snapshot("packing", String(eventId));
  if (!initial?.event) notFound();
  return <BoxList actor={memberId} initial={initial} writable={role !== "viewer"} />;
}
