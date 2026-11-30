import type { DirectoryRole } from "@/shared/admin/panel";
import type {
  CompactRepositoryItem,
  CompactRepositoryScope,
  CompactRepositorySortBy,
} from "@/shared/repositories";
import { RepositoriesDirectoryIsland } from "@/client/islands/repositories-directory";
import { IslandHost } from "@/client/server/IslandHost";

export type RepositoriesPageProps = {
  signedIn?: boolean;
  origin?: string;
  primaryNamespaceSlug?: string;
  viewerRole?: DirectoryRole;
  repositories?: CompactRepositoryItem[];
  publicRepositories?: CompactRepositoryItem[];
  initialQuery?: string;
  initialNamespace?: string;
  initialLanguage?: string;
  initialSort?: CompactRepositorySortBy;
  initialScope?: CompactRepositoryScope;
};

export function RepositoriesPage({
  signedIn = false,
  origin = "",
  primaryNamespaceSlug,
  viewerRole = "member",
  repositories = [],
  publicRepositories = [],
  initialQuery = "",
  initialNamespace = "all",
  initialLanguage = "all",
  initialSort = "updated",
  initialScope,
}: RepositoriesPageProps) {
  return (
    <IslandHost
      name="repositories-directory"
      props={{
        signedIn,
        origin,
        primaryNamespaceSlug,
        viewerRole,
        repositories,
        publicRepositories,
        initialQuery,
        initialNamespace,
        initialLanguage,
        initialSort,
        initialScope,
      }}
    >
      <RepositoriesDirectoryIsland
        signedIn={signedIn}
        origin={origin}
        primaryNamespaceSlug={primaryNamespaceSlug}
        viewerRole={viewerRole}
        repositories={repositories}
        publicRepositories={publicRepositories}
        initialQuery={initialQuery}
        initialNamespace={initialNamespace}
        initialLanguage={initialLanguage}
        initialSort={initialSort}
        initialScope={initialScope}
      />
    </IslandHost>
  );
}
