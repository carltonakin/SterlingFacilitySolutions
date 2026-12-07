import { HttpError } from "../lib/http-error.js";

export const transitions = {
  job: {
    Scheduled: ["Assigned", "Cancelled"],
    Assigned: ["En Route", "Cancelled"],
    "En Route": ["Arrived", "Cancelled"],
    Arrived: ["In Progress", "Cancelled"],
    "In Progress": ["Completed", "Cancelled"],
    Completed: [],
    Cancelled: []
  },
  scheduleRequest: {
    Pending: ["Approved", "Rejected", "Withdrawn"],
    Approved: [],
    Rejected: [],
    Withdrawn: []
  },
  lead: {
    "New Quote": ["Contacted", "Booked"],
    Contacted: ["Booked"],
    Booked: ["Completed"],
    Completed: []
  },
  contract: {
    Draft: ["Sent"],
    Sent: ["Signed"],
    Signed: ["Active"],
    Active: ["Expired", "Terminated"],
    Expired: [],
    Terminated: []
  }
} as const;

export function assertTransition(machine: keyof typeof transitions, from: string, to: string) {
  const map = transitions[machine] as Record<string, readonly string[]>;
  if (!map[from]?.includes(to)) {
    throw new HttpError(409, `Invalid ${machine} transition from ${from} to ${to}.`, "INVALID_STATE_TRANSITION");
  }
}
