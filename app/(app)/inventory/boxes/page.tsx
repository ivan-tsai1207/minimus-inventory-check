import { snapshot, workspaceMember } from "@/lib/warehouse/server";
import BoxList from "./BoxList";

export default async function BoxListPage() {
  const { memberId, role } = await workspaceMember();
  return <BoxList actor={memberId} initial={await snapshot("boxes")} writable={role !== "viewer"} />;
}
