import { CourseRefused } from "./ntulearn/read.mjs";

export async function walkCourses({ client, courses, walk }) {
  const walked = [];
  const refused = [];

  for (const course of courses) {
    try {
      walked.push(await walk({ client, course }));
    } catch (error) {
      if (!(error instanceof CourseRefused)) throw error;
      refused.push({ key: course.key, courseId: course.courseId, reason: error.message });
    }
  }

  return { courses: walked, refused };
}
