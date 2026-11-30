import type { ReactElement } from "react";

import { clientEntrypoints, type ClientEntrypoint } from "@/client/entrypoints";
import { AccountPage, type AccountPageProps } from "@/client/pages/AccountPage";
import { AdminPage, type AdminPageProps } from "@/client/pages/AdminPage";
import { AuthSignInPage, type AuthSignInPageProps } from "@/client/pages/AuthSignInPage";
import { BlobPage, type BlobPageProps } from "@/client/pages/BlobPage";
import { CommitPage, type CommitPageProps } from "@/client/pages/CommitPage";
import { CommitsPage, type CommitsPageProps } from "@/client/pages/CommitsPage";
import { ErrorPage, type ErrorPageProps } from "@/client/pages/ErrorPage";
import { HomePage, type HomePageProps } from "@/client/pages/HomePage";
import { NamespacesPage, type NamespacesPageProps } from "@/client/pages/NamespacesPage";
import { NotFoundPage } from "@/client/pages/NotFoundPage";
import { OverviewPage, type OverviewPageProps } from "@/client/pages/OverviewPage";
import { OwnerPage, type OwnerPageProps } from "@/client/pages/OwnerPage";
import { RepositoriesPage, type RepositoriesPageProps } from "@/client/pages/RepositoriesPage";
import { AdminSecurityPage, type AdminSecurityPageProps } from "@/client/pages/AdminSecurityPage";
import { AdminSettingsPage, type AdminSettingsPageProps } from "@/client/pages/AdminSettingsPage";
import { AdminStoragePage, type AdminStoragePageProps } from "@/client/pages/AdminStoragePage";
import { AdminUsersPage, type AdminUsersPageProps } from "@/client/pages/AdminUsersPage";
import { SystemAdminPage, type SystemAdminPageProps } from "@/client/pages/SystemAdminPage";
import { TreePage, type TreePageProps } from "@/client/pages/TreePage";

type ViewDefinition = {
  kind: "document" | "fragment";
  title?: string;
  clientEntrypoints?: ClientEntrypoint[];
  render: (data: Record<string, unknown>) => ReactElement;
};

function renderWithProps<Props extends object>(
  renderPage: (props: Props) => ReactElement
): (data: Record<string, unknown>) => ReactElement {
  return (data) => renderPage(data as Props);
}

const views: Record<string, ViewDefinition> = {
  home: {
    kind: "document",
    title: "Repositories · gitra",
    clientEntrypoints: [clientEntrypoints.shell, clientEntrypoints.homePage],
    render: renderWithProps((props: HomePageProps) => <HomePage {...props} />),
  },
  explore: {
    kind: "document",
    title: "Explore · gitra",
    clientEntrypoints: [clientEntrypoints.shell, clientEntrypoints.homePage],
    render: renderWithProps((props: HomePageProps) => <HomePage {...props} />),
  },
  repositories: {
    kind: "document",
    title: "Repositories · gitra",
    clientEntrypoints: [clientEntrypoints.shell, clientEntrypoints.repositoriesPage],
    render: renderWithProps((props: RepositoriesPageProps) => <RepositoriesPage {...props} />),
  },
  namespaces: {
    kind: "document",
    title: "Namespaces · gitra",
    clientEntrypoints: [clientEntrypoints.shell],
    render: renderWithProps((props: NamespacesPageProps) => <NamespacesPage {...props} />),
  },
  "404": {
    kind: "document",
    title: "404 · gitra",
    clientEntrypoints: [clientEntrypoints.shell],
    render: () => <NotFoundPage />,
  },
  error: {
    kind: "document",
    title: "Error · gitra",
    clientEntrypoints: [clientEntrypoints.shell],
    render: renderWithProps((props: ErrorPageProps) => <ErrorPage {...props} />),
  },
  owner: {
    kind: "document",
    clientEntrypoints: [clientEntrypoints.shell, clientEntrypoints.ownerPage],
    render: renderWithProps((props: OwnerPageProps) => <OwnerPage {...props} />),
  },
  overview: {
    kind: "document",
    clientEntrypoints: [clientEntrypoints.shell, clientEntrypoints.overviewPage],
    render: renderWithProps((props: OverviewPageProps) => <OverviewPage {...props} />),
  },
  tree: {
    kind: "document",
    clientEntrypoints: [clientEntrypoints.shell, clientEntrypoints.treePage],
    render: renderWithProps((props: TreePageProps) => <TreePage {...props} />),
  },
  blob: {
    kind: "document",
    clientEntrypoints: [clientEntrypoints.shell, clientEntrypoints.blobPage],
    render: renderWithProps((props: BlobPageProps) => <BlobPage {...props} />),
  },
  commit: {
    kind: "document",
    clientEntrypoints: [clientEntrypoints.shell, clientEntrypoints.commitPage],
    render: renderWithProps((props: CommitPageProps) => <CommitPage {...props} />),
  },
  commits: {
    kind: "document",
    clientEntrypoints: [clientEntrypoints.shell, clientEntrypoints.commitsPage],
    render: renderWithProps((props: CommitsPageProps) => <CommitsPage {...props} />),
  },
  "auth-signin": {
    kind: "document",
    title: "Admin login · gitra",
    clientEntrypoints: [clientEntrypoints.shell],
    render: renderWithProps((props: AuthSignInPageProps) => <AuthSignInPage {...props} />),
  },
  account: {
    kind: "document",
    title: "Account · gitra",
    clientEntrypoints: [clientEntrypoints.shell, clientEntrypoints.accountPage],
    render: renderWithProps((props: AccountPageProps) => <AccountPage {...props} />),
  },
  admin: {
    kind: "document",
    clientEntrypoints: [clientEntrypoints.shell, clientEntrypoints.adminPage],
    render: renderWithProps((props: AdminPageProps) => <AdminPage {...props} />),
  },
  "system-admin": {
    kind: "document",
    title: "Control Panel · Site Administration · gitra",
    clientEntrypoints: [clientEntrypoints.shell, clientEntrypoints.systemAdminPage],
    render: renderWithProps((props: SystemAdminPageProps) => <SystemAdminPage {...props} />),
  },
  "system-admin-repositories": {
    kind: "document",
    title: "Repositories · Control Panel · gitra",
    clientEntrypoints: [clientEntrypoints.shell, clientEntrypoints.systemAdminPage],
    render: renderWithProps((props: SystemAdminPageProps) => (
      <SystemAdminPage {...props} activeSection="repositories" />
    )),
  },
  "system-admin-tokens": {
    kind: "document",
    title: "Access Tokens · Control Panel · gitra",
    clientEntrypoints: [clientEntrypoints.shell, clientEntrypoints.systemAdminPage],
    render: renderWithProps((props: SystemAdminPageProps) => (
      <SystemAdminPage {...props} activeSection="tokens" />
    )),
  },
  "system-admin-users": {
    kind: "document",
    title: "Users · Control Panel · gitra",
    clientEntrypoints: [clientEntrypoints.shell, clientEntrypoints.adminUsersPage],
    render: renderWithProps((props: AdminUsersPageProps) => <AdminUsersPage {...props} />),
  },
  "system-admin-settings": {
    kind: "document",
    title: "Instance Settings · Control Panel · gitra",
    clientEntrypoints: [clientEntrypoints.shell, clientEntrypoints.adminSettingsPage],
    render: renderWithProps((props: AdminSettingsPageProps) => <AdminSettingsPage {...props} />),
  },
  "system-admin-security": {
    kind: "document",
    title: "Security & Policies · Control Panel · gitra",
    clientEntrypoints: [clientEntrypoints.shell],
    render: renderWithProps((props: AdminSecurityPageProps) => <AdminSecurityPage {...props} />),
  },
  "system-admin-storage": {
    kind: "document",
    title: "R2/S3 Accounts · Workspace · Control Panel · gitra",
    clientEntrypoints: [clientEntrypoints.shell, clientEntrypoints.adminStoragePage],
    render: renderWithProps((props: AdminStoragePageProps) => <AdminStoragePage {...props} />),
  },
  "system-admin-storage-files": {
    kind: "document",
    title: "R2 Files Manager · Workspace · Control Panel · gitra",
    clientEntrypoints: [clientEntrypoints.shell, clientEntrypoints.adminStoragePage],
    render: renderWithProps((props: AdminStoragePageProps) => <AdminStoragePage {...props} />),
  },
  "system-admin-storage-analysis": {
    kind: "document",
    title: "R2 Analysis · Workspace · Control Panel · gitra",
    clientEntrypoints: [clientEntrypoints.shell, clientEntrypoints.adminStoragePage],
    render: renderWithProps((props: AdminStoragePageProps) => <AdminStoragePage {...props} />),
  },
};

export function getViewDefinition(name: string): ViewDefinition | undefined {
  return views[name];
}
