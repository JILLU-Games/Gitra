import { initAdminStorageIsland } from "@/client/islands/admin-storage";
import { onReady } from "../on-ready";

onReady(() => {
  initAdminStorageIsland();
});
