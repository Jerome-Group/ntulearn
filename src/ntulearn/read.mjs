const COURSE_IN_PATH = /\/courses\/([^/?]+)/;

export function optionalIsMissing(status) {
  return status === 404 || status === 403;
}

export class CourseRefused extends Error {
  constructor(message) {
    super(message);
    this.name = "CourseRefused";
  }
}

export function readRefusal({ status, path }) {
  if (status === 401) {
    return new Error("The saved session is no longer signed in. Run: npm run login");
  }

  if (status === 403) {
    const courseId = COURSE_IN_PATH.exec(path)?.[1];
    const message = `NTULearn refused ${courseId ? `course ${courseId}` : "this read"} for this student (HTTP 403). It may be closed, or the student may no longer be enrolled — the saved session is fine, so signing in again will not open it.`;
    return courseId ? new CourseRefused(message) : new Error(message);
  }

  if (status < 200 || status >= 300) {
    return new Error(`NTULearn request failed for ${path}: HTTP ${status}`);
  }

  return null;
}
