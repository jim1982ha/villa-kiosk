// The profile for the scan: the role the page's address asks for (?role=owner|ops|guest).
const role = (new URLSearchParams(location.search).get("role") ?? "owner") as "owner" | "ops" | "guest";
export function useProfile(): any { return { role, beginSwitch: () => {}, switching: false }; }
export function ProfileProvider({ children }: any) { return children; }
export function useProfileOrNull(): any { return useProfile(); }
