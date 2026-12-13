// The new React pages' door (Awards & changes, My leave): the same checks as the original
// page at "/" (src/app/route.ts) — signed in, code step done, a department Leave Selection
// serves — and the signed-in person as the database describes them (leave_selection.me).
import "server-only";
import { redirect } from "next/navigation";
import { gate } from "@/lib/leave";

export type Me = {
  department_id: string; department_name: string; tier: "full" | "read_only"; is_admin: boolean;
  admin_basis: string | null; name: string | null; badge: string | null; roster_problems: string[];
};

export async function pageGate() {
  const g = await gate();
  if (g.kind === "signin") redirect("/sign-in");
  if (g.kind === "code") redirect("/sign-in/code");
  if (g.kind === "noaccess") redirect("/no-access");
  if (g.kind === "unavailable") redirect("/no-access?reason=unavailable");
  const { data, error } = await g.db.rpc("me", { p_department: g.department.department_id });
  if (error || !data) {
    console.error("me failed", error?.code);
    redirect("/no-access?reason=unavailable");
  }
  return { g, me: data as Me };
}
