const BASE_URL = "https://ntulearn.ntu.edu.sg";
const IDENTITY_PROVIDERS = new Set(["login.microsoftonline.com", "idp.ntu.edu.sg"]);
const SIGN_IN_PATHS = ["/webapps/login", "/auth-saml/"];

export const COURSES_URL = `${BASE_URL}/ultra/course`;

export const SIGNED_IN_URL_PATTERN = `${BASE_URL}/ultra/**`;

export function courseUrl(courseId) {
  return `${BASE_URL}/ultra/courses/${courseId}/outline`;
}

export function absoluteUrl(pathOrUrl) {
  return new URL(pathOrUrl, BASE_URL).href;
}

export function isNtulearnUrl(pathOrUrl) {
  try {
    return new URL(pathOrUrl, BASE_URL).origin === BASE_URL;
  } catch {
    return false;
  }
}

export function isIdentityProviderUrl(pathOrUrl) {
  try {
    return IDENTITY_PROVIDERS.has(new URL(pathOrUrl, BASE_URL).hostname);
  } catch {
    return false;
  }
}

// A lapsed request can stop at either end of the NTU sign-in redirect.
export function isSignInUrl(pathOrUrl) {
  if (isIdentityProviderUrl(pathOrUrl)) return true;
  try {
    const { pathname } = new URL(pathOrUrl, BASE_URL);
    return SIGN_IN_PATHS.some((path) => pathname.startsWith(path));
  } catch {
    return false;
  }
}
