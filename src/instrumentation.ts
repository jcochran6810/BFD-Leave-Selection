// Every uncaught server failure becomes one report with no personal data in it (lib/monitoring/monitoring.ts).
import type { Instrumentation } from "next";
import { reportServerError } from "@/lib/monitoring/monitoring";

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  await reportServerError(error, context?.routePath ?? request?.path);
};
