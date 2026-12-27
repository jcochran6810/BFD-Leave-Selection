// Which copy of Leave Selection this is, for a person to read out, and where to report a problem.
import { stationInsightUrl } from "./env";

/** The first part of the commit this copy was built from (next.config.ts); "dev" on a developer's machine. */
export const APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION || "dev";

/** Station Insight's help form, which knows who is asking. It is told the app and its version, nothing else. */
export function reportProblemHref(): string {
  return `${stationInsightUrl()}/report-problem?${new URLSearchParams({ app: "leave-selection", version: APP_VERSION })}`;
}
