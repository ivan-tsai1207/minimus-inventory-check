import { notFound } from "next/navigation";
import { boxIdPattern } from "@/lib/warehouse/boxes";
import { snapshot, workspaceMember } from "@/lib/warehouse/server";
import BoxDetail from "../BoxDetail";

export default async function BoxPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!boxIdPattern.test(id)) notFound();
  const { memberId, role } = await workspaceMember();
  const [initial, inventory] = await Promise.all([
    snapshot("boxes", id),
    role === "viewer" ? null : snapshot("inventory"),
  ]);
  if (!initial.box) notFound();
  return <BoxDetail id={id} actor={memberId} initial={initial} inventory={inventory} writable={role !== "viewer"} />;
}
