"use client";

import { ArrowDown, ArrowUp, Bell, ChevronDown, Star, X } from "lucide-react";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { getCourseLayoutCompatibility, type CourseLayoutHoleCount } from "@/lib/courses/course-layout";
import { isManualOnlyAlertSupport } from "@/lib/courses/intelligence";
import { courseSelectionKey } from "@/lib/courses/shared-facility";
import { referralHeaders } from "@/lib/engagement/discovery-source";
import { detectWebsiteTrafficClass, WEBSITE_TRAFFIC_CLASS_HEADER } from "@/lib/engagement/traffic-class";
import type { CourseCandidate } from "@/lib/places/google";
import { MAX_COURSE_PREFERENCES } from "@/lib/validation/search-constraints";
import styles from "./favorite-courses.module.css";

type Favorite = CourseCandidate & { courseId: string };
type Favorites = {
  courses: Favorite[] | null;
  busy: boolean;
  error: string;
  retry: () => void;
  dismiss: () => void;
  toggle: (course: CourseCandidate, saved?: Favorite) => void;
};
const FavoritesContext = createContext<Favorites | null>(null);

function sameCourse(a: CourseCandidate, b: CourseCandidate) {
  return a.courseId && b.courseId ? a.courseId === b.courseId : a.googlePlaceId === b.googlePlaceId;
}

export function FavoriteCoursesProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [courses, setCourses] = useState<Favorite[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    async function load() {
      try {
        // This first signed-in read can create the app account before an alert is saved.
        const response = await fetch("/api/favorites", {
          cache: "no-store", signal: controller.signal,
          headers: { [WEBSITE_TRAFFIC_CLASS_HEADER]: detectWebsiteTrafficClass(), ...referralHeaders() }
        });
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!Array.isArray(data.favorites)) throw new Error();
        if (!controller.signal.aborted) setCourses(data.favorites);
      } catch {
        if (!controller.signal.aborted) setError("Couldn’t load your favorites.");
      }
    }
    void load();
    return () => controller.abort();
  }, [enabled, revision]);

  async function toggle(course: CourseCandidate, saved?: Favorite) {
    if (busy || !courses) return;
    setBusy(true);
    setError("");
    try {
      const courseId = saved?.courseId ?? course.courseId;
      const response = await fetch("/api/favorites", {
        method: saved ? "DELETE" : "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(courseId ? { courseId } : { googlePlaceId: course.googlePlaceId })
      });
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (saved) {
        setCourses(courses.filter(item => item.courseId !== saved.courseId));
      } else {
        const added: Favorite = result.course;
        setCourses([added, ...courses.filter(item => item.courseId !== added.courseId)]);
      }
    } catch {
      setError(`Couldn’t update favorites for ${course.name}. Try again.`);
    } finally {
      setBusy(false);
    }
  }

  function retry() {
    setError("");
    setRevision(value => value + 1);
  }
  return <FavoritesContext.Provider value={enabled ? { courses, busy, error, retry, toggle, dismiss: () => setError("") } : null}>
    {children}
  </FavoritesContext.Provider>;
}

export function CourseNameWithFavorite({ children, course, showFavorite = true }: {
  children: ReactNode;
  course: CourseCandidate;
  showFavorite?: boolean;
}) {
  const favorites = useContext(FavoritesContext);
  if (!showFavorite || !favorites || course.mode === "SIMULATOR") return children;
  const saved = favorites.courses?.find(item => sameCourse(item, course));
  if (!saved && course.publicAccessStatus === "REVIEW_REQUIRED") return children;
  const label = saved ? `Remove ${course.name} from favorites` : `Add ${course.name} to favorites`;
  return <div className={styles.nameLine}>
    {children}
    <button type="button" className={styles.star} aria-label={label} title={label}
      aria-pressed={Boolean(saved)} disabled={favorites.busy || !favorites.courses}
      onClick={() => favorites.toggle(course, saved)}>
      <Star aria-hidden size={14} fill={saved ? "currentColor" : "none"} />
    </button>
  </div>;
}

function unavailableReason(course: CourseCandidate, holes: CourseLayoutHoleCount | null) {
  if (course.publicAccessStatus === "REVIEW_REQUIRED" || isManualOnlyAlertSupport(course.alertSupport)) {
    return "Alerts unavailable";
  }
  if (getCourseLayoutCompatibility(course.layoutHoleCounts, holes) === "incompatible") {
    return `Doesn’t match your ${holes}-hole filter`;
  }
  return "";
}

export function FavoriteCourses({ holes, onNotify }: {
  holes: CourseLayoutHoleCount | null;
  onNotify: (course: CourseCandidate) => void;
}) {
  const favorites = useContext(FavoritesContext);
  if (!favorites) return null;
  const { courses, error, retry } = favorites;
  return <>
    {error && (courses
      ? <div className="alert-failure-toast" role="alert">
          <Star aria-hidden size={20} />
          <strong>{error}</strong>
          <button className="alert-failure-toast-close" type="button" aria-label="Dismiss favorites error" onClick={favorites.dismiss}>
            <X size={18} />
          </button>
        </div>
      : <div className={styles.error} role="alert">{error} <button type="button" onClick={retry}>Retry</button></div>)}
    {courses && <details className={styles.panel}>
      <summary><Star aria-hidden size={18} fill="currentColor" /> Favorite courses ({courses.length})
        <ChevronDown size={18} aria-hidden />
      </summary>
      <p>{courses.length ? "Choose a course to start an alert. Add and rank more favorites in the next step."
        : "Star a golf course in your results to find it here next time."}</p>
      {courses.map(course => {
        const reason = unavailableReason(course, holes);
        return <div className={styles.row} key={course.courseId}>
          <div className={styles.details}>
            <CourseNameWithFavorite course={course}><strong>{course.name}</strong></CourseNameWithFavorite>
            <small>{course.address}</small>
            {course.publicAccessStatus === "UNVERIFIED" && <small>Public access unconfirmed</small>}
            {reason && <small>{reason}</small>}
          </div>
          {!reason && <button className={styles.notify} type="button" aria-label={`Start alert with ${course.name}`}
            onClick={() => onNotify(course)}><Bell size={15} aria-hidden /> Notify me</button>}
        </div>;
      })}
    </details>}
  </>;
}

export function RankedAlertCourses({ selected, onChange, holes, saving }: {
  selected: CourseCandidate[];
  onChange: (courses: CourseCandidate[]) => void;
  holes: CourseLayoutHoleCount | null;
  saving: boolean;
}) {
  const favorites = useContext(FavoritesContext);
  const options = favorites?.courses?.filter(item => !selected.some(course => sameCourse(course, item))) ?? [];
  if (selected.length < 2 && !options.length) {
    return <p className="notify-course-name">{selected[0]?.name}</p>;
  }
  function move(index: number, offset: number) {
    const next = [...selected];
    next.splice(index + offset, 0, ...next.splice(index, 1));
    onChange(next);
  }
  return <fieldset className={styles.ranking} disabled={saving}>
    <legend>Course priority · {selected.length} of {MAX_COURSE_PREFERENCES}</legend>
    {selected.map((course, index) => <div key={courseSelectionKey(course)} className={styles.rank}>
      <strong>{index + 1}. {course.name}</strong>
      {selected.length > 1 && <div>
        <button type="button" disabled={!index} aria-label={`Move ${course.name} up`} onClick={() => move(index, -1)}><ArrowUp size={16} /></button>
        <button type="button" disabled={index === selected.length - 1} aria-label={`Move ${course.name} down`} onClick={() => move(index, 1)}><ArrowDown size={16} /></button>
        <button type="button" aria-label={`Remove ${course.name} from alert`} onClick={() => onChange(selected.filter(item => item !== course))}><X size={16} /></button>
      </div>}
    </div>)}
    {options.length > 0 && selected.length < MAX_COURSE_PREFERENCES &&
      <select aria-label="Add a favorite course" value="" onChange={event => {
        const course = options.find(item => item.courseId === event.target.value);
        if (course && !unavailableReason(course, holes)) onChange([...selected, course]);
      }}>
        <option value="" disabled>Add a favorite course</option>
        {options.map(course => {
          const reason = unavailableReason(course, holes);
          return <option key={course.courseId} value={course.courseId} disabled={Boolean(reason)}>
            {course.name}{reason ? ` · ${reason}` : course.address ? ` · ${course.address}` : ""}
          </option>;
        })}
      </select>}
  </fieldset>;
}
