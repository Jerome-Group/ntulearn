const CAMPUS = "https://ntulearn.ntu.edu.sg";
const IDENTITY_PROVIDERS = new Set(["login.microsoftonline.com", "idp.ntu.edu.sg"]);
const SIGN_IN_PATHS = ["/webapps/login", "/auth-saml/"];

export const COURSES_URL = `${CAMPUS}/ultra/course`;

export function courseUrl(courseId: string): string {
  return `${CAMPUS}/ultra/courses/${encodeURIComponent(courseId)}/outline`;
}

export function parseUrl(value: string, base = CAMPUS): URL | null {
  if (!value.trim()) return null;
  try {
    return new URL(value, base);
  } catch {
    return null;
  }
}

export function isCampusUrl(url: URL | null): url is URL {
  return (
    url !== null &&
    url.protocol === "https:" &&
    url.origin === CAMPUS &&
    !url.username &&
    !url.password
  );
}

export function isIdentityProviderUrl(url: URL | null): boolean {
  return url !== null && IDENTITY_PROVIDERS.has(url.hostname);
}

export function isSignInUrl(url: URL | null): boolean {
  return (
    isIdentityProviderUrl(url) ||
    (isCampusUrl(url) && SIGN_IN_PATHS.some((path) => url.pathname.startsWith(path)))
  );
}
