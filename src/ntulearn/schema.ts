import { z } from "zod";
import { Problem } from "../config.ts";

export const idSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (value) =>
      value === value.trim() &&
      value !== "." &&
      value !== ".." &&
      !/[/\\\u0000-\u001f\u007f]/.test(value),
  );
const name = z.string().refine((value) => value.trim().length > 0);
const text = z.string().nullish();
const date = z.union([z.string(), z.number().min(-8.64e15).max(8.64e15)]).nullish();
const body = z.object({ displayText: text, rawText: text }).nullish();

export const courseSchema = z.object({
  id: idSchema,
  displayId: text,
  courseId: text,
  displayName: name,
  description: text,
});

export const announcementSchema = z.object({
  id: idSchema,
  title: name,
  body,
  createdDate: date,
  modifiedDate: date,
});

export const conversationSchema = z.object({ id: idSchema });

export const attachmentMetadata = z.object({
  id: text,
  fileId: text,
  fileSize: z.union([z.number(), z.string()]).nullish(),
  fileName: text,
  linkName: text,
  displayName: text,
  mimeType: text,
});

export const embedSchema = attachmentMetadata.extend({
  permanentUrl: text,
  resourceUrl: text,
  viewerUrl: text,
  url: text,
  title: text,
});

const contentDetail = z.object({
  isFolder: z.boolean().nullish(),
  file: embedSchema.nullish(),
  url: text,
  launchUrl: text,
  launchLink: text,
  placement: z.object({ launchLink: text }).nullish(),
  test: z.unknown().optional(),
  courseContent: text,
  isDiscussionCreatedByStudent: z.boolean().nullish(),
  linkSourceId: text,
  linkSourceTable: text,
});

export const itemSchema = z.object({
  id: idSchema,
  parentId: idSchema.nullish(),
  title: name,
  position: z.number().int().min(-1).nullish(),
  contentHandler: text,
  contentDetailUrl: text,
  contentDetail: z.record(z.string(), contentDetail.nullish()).nullish(),
  description: text,
  body,
  modifiedDate: date,
  genericReadOnlyData: z.object({ dueDate: z.unknown().optional() }).nullish(),
});

export type Course = z.output<typeof courseSchema>;
export type Announcement = z.output<typeof announcementSchema>;
export type Item = z.output<typeof itemSchema>;
export type Attachment = z.output<typeof attachmentMetadata> & { resourceUrl: string };

type CampusCategory =
  | "user identity"
  | "course"
  | "file item"
  | "collection page"
  | "collection rows"
  | "course identity";

export function parseCampus<T>(schema: z.ZodType<T>, value: unknown, category: CampusCategory): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const message = `NTULearn returned invalid ${category}.`;
  if (category === "collection page" || category === "collection rows")
    throw new Problem(`${message} Check for an upstream content format change.`);
  throw new Error(message);
}
