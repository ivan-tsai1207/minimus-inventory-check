import { snapshot, workspaceMember } from "@/lib/warehouse/server";
import InventoryClient from "./InventoryClient";
export default async function InventoryPage() {
  const { memberId, role } = await workspaceMember();
  return (
    <InventoryClient
      actor={memberId}
      role={role}
      initial={await snapshot("inventory")}
    />
  );
}
