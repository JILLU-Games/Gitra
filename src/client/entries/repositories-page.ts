import { initRepositoriesDirectoryIsland } from "@/client/islands/repositories-directory";
import { onReady } from "../on-ready";

onReady(() => {
  initRepositoriesDirectoryIsland();
});
