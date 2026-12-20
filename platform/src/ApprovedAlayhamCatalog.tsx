export default function ApprovedAlayhamCatalog({ user: _user }: { user: { uid: string; getIdToken: (forceRefresh?: boolean) => Promise<string> } | null }) {
  // The AlayhamCell catalog administration UI is intentionally cleared.
  // Supplier data, server routes, and purchase processing remain untouched.
  return null;
}
