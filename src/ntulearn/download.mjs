import { isSupplied } from "./content.mjs";
import { absoluteUrl, isSignInUrl } from "./urls.mjs";

const HTML_TYPES = new Set(["text/html", "application/xhtml+xml"]);
const HTML_EXTENSIONS = [".html", ".htm", ".xhtml"];

// NTULearn can return HTTP 200 for sign-in and error pages.
// Reported fileSize has been missing or inaccurate.
export function downloadRefusal({ attachment, url, contentType }) {
  const name = attachmentClaim(attachment).name || "a file";

  if (isSignInUrl(url)) {
    return `Not signed in while downloading ${name}: the download was answered by the sign-in page at ${addressOf(url)}. Run: npm run login`;
  }

  if (isHtml(contentType) && !isWebPage(attachment)) {
    return `NTULearn answered the download of ${name} with a web page (${contentType}) rather than the file. Open the item in NTULearn to see whether the file is still there.`;
  }

  return null;
}

export function downloadedType(attachment, headers) {
  const arrived = headers["content-type"] || null;
  const { type } = attachmentClaim(attachment);
  const claimed = isSupplied(type) ? type : null;
  const disagrees = claimed !== null && mediaType(claimed) !== mediaType(arrived);
  return { mimeType: arrived, ...(disagrees ? { claimedMimeType: claimed } : {}) };
}

// Body embeds use linkName. Attached files use fileName.
function attachmentClaim(attachment) {
  return {
    name: attachment.fileName || attachment.linkName || attachment.displayName || "",
    type: attachment.mimeType,
  };
}

function isWebPage(attachment) {
  const { name, type } = attachmentClaim(attachment);
  return isHtml(type) || HTML_EXTENSIONS.some((ext) => name.toLowerCase().endsWith(ext));
}

function isHtml(contentType) {
  return HTML_TYPES.has(mediaType(contentType));
}

function mediaType(contentType) {
  return (contentType ?? "").split(";")[0].trim().toLowerCase();
}

function addressOf(url) {
  const { origin, pathname } = new URL(absoluteUrl(url));
  return `${origin}${pathname}`;
}
