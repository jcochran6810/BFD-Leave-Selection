// The one bridge between the original site's store (public/js/store-stationinsight.js)
// and the database. Each request the site makes is one database function, called as
// the signed-in person; the database decides whether they may (see supabase/migrations).
import "server-only";
import { cookies } from "next/headers";
import { DEPT_COOKIE, currentSession, dbAs, secondFactorNeeded, type Db, type Session } from "@/lib/auth/session";

export type MyDepartment = { department_id: string; department_name: string; tier: "full" | "read_only"; is_admin: boolean };

/** Where the person stands before any page is drawn. */
export type Gate =
  | { kind: "signin" }
  | { kind: "code" }
  | { kind: "unavailable" }
  | { kind: "noaccess" }
  | { kind: "ok"; session: Session; db: Db; department: MyDepartment };

export async function gate(): Promise<Gate> {
  const session = await currentSession();
  if (!session) return { kind: "signin" };
  if (await secondFactorNeeded(session)) return { kind: "code" };
  const db = dbAs(session.accessToken);
  const { data, error } = await db.rpc("my_departments");
  if (error) {
    // an expired or refused token reads as "sign in again"; anything else is a setup problem
    if (error.code === "PGRST301" || error.code === "PGRST303" || error.message?.includes("JWT")) return { kind: "signin" };
    console.error("my_departments failed", error.code);
    return { kind: "unavailable" };
  }
  const all = (data ?? []) as MyDepartment[];
  if (all.length === 0) return { kind: "noaccess" };
  // the person's pick is only a hint: it must be one the database just listed for them
  const wanted = (await cookies()).get(DEPT_COOKIE)?.value;
  const department = all.find((d) => d.department_id === wanted) ?? all[0]!;
  return { kind: "ok", session, db, department };
}

export { request, toRpc, refusal, type LeaveRequest } from "@/lib/leave-protocol";
