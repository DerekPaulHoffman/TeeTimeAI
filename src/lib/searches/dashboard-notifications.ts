import { parseCourseLocalWindowEnd } from "@/lib/searches/window-end";
import { groupAlertDates } from "./alert-dates";

type NotificationSearch = {
  alertGroupId?: string | null;
  status: string;
  date: Date;
  endTime: string;
  preferences: readonly { course: { id: string; name: string; timeZone: string } }[];
};

export function getNotificationTitle(preferences: NotificationSearch["preferences"]) {
  const names = preferences.map(preference => preference.course.name);
  if (!names.length) return "Tee time alert";
  return names.length === 1 ? names[0] : `${names[0]} + ${names.length - 1} ${names.length === 2 ? "other course" : "other courses"}`;
}

export function groupDashboardNotifications<T extends NotificationSearch>(searches: readonly T[], now = new Date()) {
  const isCurrent = (search: T) => search.status === "ACTIVE" && !notificationWindowEnded(
    search.date.toISOString().slice(0, 10), search.endTime,
    search.preferences.map(preference => preference.course.timeZone), now
  );
  const groups = groupAlertDates(searches);
  const activeGroups: T[][] = [];
  const historyGroups: T[][] = [];
  const paused: T[] = [];
  for (const group of groups) {
    const current = group.filter(isCurrent);
    if (current.length) {
      activeGroups.push(current);
      continue;
    }
    const pending = group.filter(row => row.status === "PAUSED");
    const upcoming = pending.filter(row => !notificationWindowEnded(row.date.toISOString().slice(0, 10),
      row.endTime, row.preferences.map(p => p.course.timeZone), now));
    const visible = upcoming.length ? upcoming : pending.length ? pending : group;
    if (pending.length) paused.push(visible[0]);
    historyGroups.push(visible);
  }
  const active = activeGroups.map(group => group[0]);
  const history = historyGroups.map(group => group[0]);
  return {
    active, paused, history, activeGroups, historyGroups,
    slotsUsed: groups.filter(group => group.some(search => search.status === "ACTIVE" || search.status === "PAUSED")).length,
    monitoredCourseCount: new Set(active.flatMap(search => search.preferences.map(preference => preference.course.id))).size
  };
}

export function notificationWindowEnded(date: string, endTime: string, timeZones: readonly string[], now: Date) {
  if (!timeZones.length) return false;
  return timeZones.every(timeZone => {
    try { return parseCourseLocalWindowEnd(date, endTime, timeZone).getTime() <= now.getTime(); }
    catch { return false; }
  });
}
