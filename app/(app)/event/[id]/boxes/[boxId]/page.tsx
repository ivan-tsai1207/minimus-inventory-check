import { notFound } from "next/navigation";
import { boxIdPattern, parseEventId } from "@/lib/warehouse/boxes";
import { snapshot, workspaceMember } from "@/lib/warehouse/server";
import BoxDetail from "../../../../inventory/boxes/BoxDetail";

export default async function EventBoxPage({ params }: { params: Promise<{ id: string; boxId: string }> }) {
  const { id, boxId } = await params;
  const eventId = parseEventId(id);
  if (!eventId || !boxIdPattern.test(boxId)) notFound();
  const { memberId, role } = await workspaceMember();
  const initial = await snapshot("packing", String(eventId), undefined, boxId);
  if (!initial?.box) notFound();
  return <BoxDetail id={boxId} actor={memberId} initial={initial} inventory={null} writable={role !== "viewer"} />;
}
